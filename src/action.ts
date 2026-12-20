import { appendFileSync, readFileSync } from "node:fs";
import { appSlug } from "./app-identity.ts";
import { parseTrustedSpecBotsEnv } from "./automation/spec-handoff.ts";
import { respond } from "./conversation.ts";
import { digest } from "./core.ts";
import { mintAppToken, revokeAppToken } from "./github/app.ts";
import { authority, canReview } from "./github/authority.ts";
import { conversationPolicy, conversationRequest } from "./github/conversation.ts";
import { jobProgress } from "./github/job-progress.ts";
import { acknowledge } from "./github/reactions.ts";
import { GitHubStatusError, object, requireValue as ok, Rest, sameName } from "./github/rest.ts";
import { GitHub, ReviewAuthorizationError, sameAuthorization } from "./github.ts";
import { hostedTriage } from "./hosted.ts";
import { planKnowledge, repositorySettings } from "./knowledge/index.ts";
import { guided } from "./learning.ts";
import { offline } from "./offline.ts";
import { readPersonality } from "./personality.ts";
import { phase, preparedReview } from "./phases.ts";
import { isHandle, reviewName } from "./profiles.ts";
import { recipeAction } from "./recipes/action.ts";
import { chat, retryReviewRequest, reviewFailureMessage, route } from "./review.ts";
import { OutputLimitError, ReviewBlocked } from "./review-errors.ts";
import { setup } from "./teams.ts";

function required(key: string) {
  const value = process.env[key];
  if (!value) throw new Error("Missing required input.");
  return value;
}

async function main() {
  const step = required("INPUT_PHASE");
  const appId = process.env.HEXYBOT_APP_ID;
  async function mint(repoId: number) {
    return mintAppToken(
      Number(appId),
      Number(required("HEXYBOT_INSTALLATION_ID")),
      repoId,
      required("HEXYBOT_APP_PRIVATE_KEY"),
      { pull_requests: "write" },
    );
  }
  if (step === "app-check") {
    if (required("GITHUB_EVENT_NAME") !== "workflow_dispatch") throw new Error();
    await revokeAppToken(await mint(Number(required("GITHUB_REPOSITORY_ID"))));
    console.log("HexyBot minted and revoked a repository-scoped App token.");
    return;
  }
  const event = JSON.parse(readFileSync(required("GITHUB_EVENT_PATH"), "utf8"));
  if (step === "wip" || step === "recipes") {
    const result = await recipeAction(
      step,
      required("GITHUB_EVENT_NAME"),
      event,
      required("GITHUB_REPOSITORY"),
      Number(required("GITHUB_REPOSITORY_ID")),
      required("INPUT_GITHUB-TOKEN"),
    );
    appendFileSync(required("GITHUB_STEP_SUMMARY"), `${result.summary}\n`);
    if (!result.pass) process.exitCode = 1;
    return;
  }
  if (step === "offline") {
    const summary = await offline(
      process.cwd(),
      required("GITHUB_EVENT_NAME"),
      event,
      required("GITHUB_SHA"),
    );
    appendFileSync(required("GITHUB_STEP_SUMMARY"), `${summary}\n`);
    console.log(summary);
    return;
  }
  const style = readPersonality(process.env.HEXYBOT_PERSONALITY || undefined);
  const automatic = required("GITHUB_EVENT_NAME") === "pull_request_target";
  if (
    (automatic
      ? step === "triage" ||
        step === "conversation" ||
        !["all", "ready"].includes(process.env.HEXYBOT_AUTO_REVIEW ?? "") ||
        (event.action === "synchronize" && process.env.HEXYBOT_AUTO_REVIEW !== "all")
      : required("GITHUB_EVENT_NAME") !== "issue_comment") ||
    required("GITHUB_RUN_ATTEMPT") !== "1"
  )
    throw new Error();
  if (step === "triage" || step === "conversation") {
    let appToken: string | undefined;
    const write = async () => {
      if (!appId) return { token: required("INPUT_GITHUB-TOKEN") };
      appToken ??= await mintAppToken(
        Number(appId),
        Number(required("HEXYBOT_INSTALLATION_ID")),
        Number(required("GITHUB_REPOSITORY_ID")),
        required("HEXYBOT_APP_PRIVATE_KEY"),
        { issues: "write" },
      );
      return { token: appToken };
    };
    let finish: Awaited<ReturnType<typeof acknowledge>> | undefined;
    const react = async (comment: number) => {
      if (process.env.HEXYBOT_REACTIONS === "false") return;
      try {
        finish = await acknowledge(required("GITHUB_REPOSITORY"), comment, (await write()).token);
      } catch {
        console.warn("Comment reactions unavailable.");
      }
    };
    const update = jobProgress("triage", event.issue?.number, async () => (await write()).token);
    let recheck: (() => Promise<void>) | undefined;
    let completed = false;

    try {
      if (step === "conversation") {
        const repo = required("GITHUB_REPOSITORY"),
          repoId = Number(required("GITHUB_REPOSITORY_ID"));
        const conversation = conversationPolicy({
          bot: Number(required("HEXYBOT_BOT_ID")),
        });
        const turn = conversationRequest(required("GITHUB_EVENT_NAME"), event, {
          repo,
          repoId,
          conversation,
        });
        if (!turn) return;
        const ownerId = Number(required("GITHUB_REPOSITORY_OWNER_ID")),
          base = required("GITHUB_SHA");
        ok(
          appId &&
            event.repository.owner.id === ownerId &&
            required("GITHUB_WORKFLOW_SHA") === base &&
            required("GITHUB_REF") === "refs/heads/" + event.repository.default_branch &&
            sameName(turn.login, required("GITHUB_ACTOR")) &&
            sameName(turn.login, required("GITHUB_TRIGGERING_ACTOR")),
        );
        const api = new Rest(required("INPUT_GITHUB-TOKEN"), fetch);
        await respond(turn, {
          repo,
          repoId,
          conversation,
          appId: Number(appId),
          style,
          api,
          pulls: api,
          workflow: { ownerId, base },
          write: async () => new Rest((await write()).token, fetch),
          engine: async (system, data, signal) => {
            await react(turn.comment);
            return chat(
              route(required("INPUT_PROVIDER"), process.env.INPUT_MODEL),
              required("INPUT_MODEL-KEY"),
            )(system, data, signal);
          },
        });
        return;
      }
      await hostedTriage({
        started: async (authorize) => {
          recheck = authorize;
          await react(event.comment.id);
          await update("triage", authorize);
        },
        compliance: process.env.HEXYBOT_COMPLIANCE === "true",
        style,
        peer: peerGrant(process.env.HEXYBOT_TRIAGE_BOTS),
        trustedSpecBots: process.env.HEXYBOT_TRUSTED_SPEC_BOTS
          ? parseTrustedSpecBotsEnv(process.env.HEXYBOT_TRUSTED_SPEC_BOTS)
          : undefined,
        actor: required("GITHUB_ACTOR"),
        repo: required("GITHUB_REPOSITORY"),
        repoId: Number(required("GITHUB_REPOSITORY_ID")),
        event,
        eventName: required("GITHUB_EVENT_NAME"),
        readToken: required("INPUT_GITHUB-TOKEN"),
        appId: appId ? Number(appId) : undefined,
        engine: async (system, data, signal) => {
          return chat(
            route(required("INPUT_PROVIDER"), process.env.INPUT_MODEL),
            process.env.HEXYBOT_REASON_KEY ?? required("INPUT_MODEL-KEY"),
          )(system, data, signal);
        },
        write,
      });
      completed = true;
    } finally {
      if (recheck) await update(completed ? "finished" : "stopped", recheck);
      await finish?.(step === "triage" ? completed : undefined);
      if (appToken)
        await revokeAppToken(appToken).catch(() =>
          console.warn("App token revocation could not be confirmed."),
        );
    }
    return;
  }
  const body = automatic ? `@${appSlug} review` : object(event.comment).body;
  const profile = reviewName(body);
  const plan = setup({
    ...process.env,
    HEXYBOT_PROVIDER: required("INPUT_PROVIDER"),
    HEXYBOT_MODEL: process.env.INPUT_MODEL,
  }).resolve(
    isHandle(body) ? "handle" : "review",
    String(body).split(" ").length === 3 ? profile : undefined,
  );
  const members = plan.mode === "solo" ? undefined : plan.members;
  const config = plan.members[0];
  if (!config) throw new Error();
  const inlineBotId = process.env.HEXYBOT_INLINE_BOT_ID
    ? Number(process.env.HEXYBOT_INLINE_BOT_ID)
    : undefined;
  if (inlineBotId !== undefined && (!Number.isSafeInteger(inlineBotId) || inlineBotId <= 0))
    throw new Error();
  const knowledge = process.env.HEXYBOT_KNOWLEDGE
    ? planKnowledge(
        JSON.parse(process.env.HEXYBOT_KNOWLEDGE),
        {
          ownerId: Number(required("GITHUB_REPOSITORY_OWNER_ID")),
          repoId: Number(required("GITHUB_REPOSITORY_ID")),
          private: event.repository.private === true,
        },
        "review",
        undefined,
        repositorySettings(process.env),
      )
    : undefined;
  const ctx = {
    prSummary: process.env.HEXYBOT_PR_SUMMARY === "true",
    peer: peerGrant(process.env.HEXYBOT_REVIEW_BOTS),
    access: async (pull: Record<string, unknown>) => {
      const repoId = Number(required("GITHUB_REPOSITORY_ID"));
      const ownerId = Number(required("GITHUB_REPOSITORY_OWNER_ID"));
      if (
        event.repository.id !== repoId ||
        event.repository.owner.id !== ownerId ||
        object(pull.base).sha !== required("GITHUB_SHA") ||
        required("GITHUB_REF") !== `refs/heads/${event.repository.default_branch}` ||
        required("GITHUB_WORKFLOW_SHA") !== required("GITHUB_SHA")
      )
        throw Error("Stale review workflow.");
      if (knowledge?.entries.length) {
        const live = object(object(pull.base).repo);
        if (live.private !== knowledge.scope.private || object(live.owner).id !== ownerId)
          throw Error("Repository scope changed.");
      }
      const access = await authority(
        {
          repo: required("GITHUB_REPOSITORY"),
          repoId,
          ownerId,
          bot: Number(process.env.HEXYBOT_BOT_ID || 0),
        },
        process.env.HEXYBOT_ORG_READ_TOKEN ?? "",
        JSON.parse(process.env.HEXYBOT_DISABLE || "[]"),
      );
      if (!canReview(pull, access)) throw Error("Outside configured review scope.");
      return digest(access);
    },
    inlineBotId,
    profile,
    automatic,
    handle: isHandle(body),
    repo: required("GITHUB_REPOSITORY"),
    actor: required("GITHUB_ACTOR"),
    triggeringActor: required("GITHUB_TRIGGERING_ACTOR"),
    event,
  };

  const run = {
    motion: process.env.HEXYBOT_MOTION !== "false",
    hostedRecovery: true,
    compliance: process.env.HEXYBOT_COMPLIANCE === "true" || undefined,
    knowledge,
    style,
    ctx,
    config,
    advisor: process.env.HEXYBOT_COUNCIL_ADVISOR === "true",
    verify: plan.mode !== "adaptive" ? plan.verify : undefined,
    members: plan.mode === "adaptive" ? undefined : members,
    router: plan.mode === "adaptive" ? plan.router : undefined,
    team: plan.mode === "team" ? plan.name : undefined,
    id: required("GITHUB_RUN_ID"),
  };
  if (step === "progress" || step === "finish") {
    const prepared = preparedReview(required("INPUT_PACKET"));
    if (!prepared) return;
    const api = new GitHub(required("INPUT_GITHUB-TOKEN"), fetch);
    const authorize = async () => ok(sameAuthorization(await api.authorize(ctx), prepared));
    let token: string | undefined;
    try {
      if (step === "progress") await authorize();
      else {
        // Bind cleanup to the original event. A changed live head, base or
        // command must prevent publication without stranding the active note.
        const repo = object(event.repository);
        const target = object(automatic ? event.pull_request : event.issue);
        ok(
          sameName(repo.full_name, ctx.repo) &&
            repo.id === Number(required("GITHUB_REPOSITORY_ID")) &&
            object(repo.owner).id === Number(required("GITHUB_REPOSITORY_OWNER_ID")) &&
            prepared.number === target.number &&
            prepared.base === required("GITHUB_SHA") &&
            (automatic
              ? prepared.commentId === 0 && prepared.head === object(target.head).sha
              : !!target.pull_request && prepared.commentId === object(event.comment).id),
        );
      }
      const update = jobProgress(
        "review",
        prepared.number,
        async () => (token ??= await mint(Number(required("GITHUB_REPOSITORY_ID")))),
      );
      const stopped = process.env["INPUT_REVIEW-FAILED"] === "true";
      await update(
        step === "progress" ? "review" : stopped ? "stopped" : "finished",
        authorize,
        prepared.head,
      );
    } finally {
      if (token)
        await revokeAppToken(token).catch(() =>
          console.warn("App token revocation could not be confirmed."),
        );
    }
    return;
  }
  if (step === "reason") {
    const hostedChat = (route: import("./review.ts").Route, key: string) =>
      chat(route, key, fetch, undefined, process.env, "hosted-review");
    const engine: import("./review.ts").Engine = (system, data, signal) =>
      hostedChat(config, process.env.HEXYBOT_REASON_KEY ?? required("INPUT_MODEL-KEY"))(
        system,
        data,
        signal,
      );
    const feedback = process.env.HEXYBOT_REVIEW_LEARNING;
    const apply = (base: import("./review.ts").Engine) =>
      feedback
        ? guided(
            base,
            JSON.parse(feedback),
            Number(required("GITHUB_REPOSITORY_OWNER_ID")),
            Number(required("GITHUB_REPOSITORY_ID")),
          )
        : base;
    const measured =
      (
        route: import("./review.ts").Route,
        base: import("./review.ts").Engine,
      ): import("./review.ts").Engine =>
      async (...args) => {
        const start = performance.now();
        let outcome = "response";
        try {
          const answer = await base(...args);
          try {
            if (JSON.parse(answer)?.refusal) outcome = "refused";
          } catch {
            outcome = "invalid-json";
          }
          return answer;
        } catch (error) {
          outcome =
            error instanceof ReviewBlocked
              ? error.kind
              : error instanceof OutputLimitError
                ? "truncated"
                : error instanceof Error && error.name === "TimeoutError"
                  ? "timeout"
                  : "failed";
          throw error;
        } finally {
          console.log(
            JSON.stringify({
              event: "review-request",
              provider: route.provider,
              model: route.model,
              outcome,
              elapsedMs: Math.round(performance.now() - start),
            }),
          );
        }
      };
    const report = await phase({
      ...run,
      step,
      credentials: process.env,
      liveScope: async () =>
        (
          await new Rest(required("HEXYBOT_SCOPE_TOKEN"), fetch).json(
            "/repos/" + required("GITHUB_REPOSITORY"),
          )
        ).data,
      engine: retryReviewRequest(measured(config, apply(engine))),
      reviewerFailed: (error) => console.warn(`::warning::${reviewFailureMessage(error)}`),
      available: (member) => !!process.env[member.secret]?.trim(),
      worker: (member) =>
        retryReviewRequest(measured(member, apply(hostedChat(member, required(member.secret))))),
      packet: required("INPUT_PACKET"),
    });
    appendFileSync(required("GITHUB_OUTPUT"), `report=${report}\n`);
  } else if (step === "prepare" || step === "publish") {
    let appToken: string | undefined;
    const app =
      step === "publish" && appId
        ? {
            id: Number(appId),
            token: async () => (appToken ??= await mint(Number(object(event.repository).id))),
          }
        : undefined;
    const api = new GitHub(
      required("INPUT_GITHUB-TOKEN"),
      fetch,
      app,
      appId ? Number(appId) : undefined,
    );
    if (step === "prepare") {
      const graph = process.env.HEXYBOT_REVIEW_GRAPH;
      let lookupKeys: string[] = [];
      const packet = await phase({
        lookupKeys: (keys) => {
          lookupKeys = keys;
        },
        ...run,
        step,
        api,
        context: graph
          ? (auth, raw, input) =>
              api.reviewHints(
                ctx,
                auth,
                raw,
                input,
                JSON.parse(graph),
                !!run.verify && process.env.HEXYBOT_REVIEW_CALLER_SOURCE === "true",
              )
          : undefined,
      });
      appendFileSync(
        required("GITHUB_OUTPUT"),
        `key=${config.secret}\nkeys=${JSON.stringify(members?.map((m) => m.secret) ?? [])}\nlookup_keys=${JSON.stringify(lookupKeys)}\nprovider=${members?.find((m) => m.provider.startsWith("pi/"))?.provider ?? config.provider}\npacket=${packet}\n`,
      );
    } else {
      try {
        const failure = process.env["INPUT_REVIEW-FAILED"] === "true";
        await phase({
          ...run,
          step,
          api,
          failure,
          report: required(failure ? "INPUT_PACKET" : "INPUT_REPORT"),
        });
      } finally {
        if (appToken)
          await revokeAppToken(appToken).catch(() =>
            console.warn("App token revocation could not be confirmed. The token will expire."),
          );
      }
    }
  } else throw new Error();
}

function peerGrant(raw: string | undefined) {
  return raw
    ? { self: Number(process.env.HEXYBOT_BOT_ID), allowed: JSON.parse(raw) as unknown }
    : undefined;
}

try {
  await main();
} catch (error) {
  if (error instanceof GitHubStatusError || error instanceof ReviewAuthorizationError)
    console.error(`::error::${error.message}`);
  else if (process.env.INPUT_PHASE === "reason")
    console.error(`::error::${reviewFailureMessage(error)}`);
  console.error(
    ["wip", "recipes"].includes(process.env.INPUT_PHASE ?? "")
      ? "::error::Could not verify the event, repository, configuration or current GitHub evidence."
      : process.env.INPUT_PHASE === "conversation"
        ? "::error::I couldn’t confirm the discussion reply. Check the App, actor and current thread before retrying."
        : process.env.INPUT_PHASE === "triage"
          ? "::error::I couldn’t confirm issue triage. Check the issue and command permissions, then look for an existing reply before retrying."
          : process.env.INPUT_PHASE === "offline"
            ? "::error::I couldn’t compare these revisions. Check the checkout and commit history."
            : "::error::I couldn’t complete this review. Check permissions, the current PR revision and model settings. Look for a posted review before retrying. No approval was issued.",
  );
  process.exitCode = 1;
}
