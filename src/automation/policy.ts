import { digest, riskyText, unsafeChar } from "../core.ts";
import { conversationPolicy } from "../github/conversation.ts";
import { issueTypes, stopLabel, watchLabel } from "../github/ownership.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import { readPersonality } from "../personality.ts";
import { select } from "../profiles.ts";
import { routingPolicy } from "./capacity.ts";
import { codeFix } from "./code-fix.ts";
import { profiles as diagnosticProfiles } from "./context.ts";
import { incoming } from "./dispatch.ts";
import { knowledgeConfig } from "./knowledge.ts";
import { linkedConfig, trackingConfig } from "./linked.ts";
import { type GatewayProfile, gatewayModels, isTask, type Task } from "./models.ts";
import { destinations } from "./notifications.ts";
import { securityPaths, securityRule } from "./security-updates.ts";
import { trustedSpecBots } from "./spec-handoff.ts";
import { workflowFor } from "./workflows.ts";

function texts(input: unknown): string[] {
  ok(
    Array.isArray(input) &&
      input.length <= 20 &&
      input.every(
        (s) =>
          typeof s === "string" &&
          s.length &&
          s.length < 240 &&
          !unsafeChar.test(s) &&
          !riskyText.test(s),
      ),
  );
  return input;
}
export function policy(input: unknown) {
  const c = object(input);
  const keys = [
    "repo",
    "repoId",
    "installation",
    "owners",
    "mode",
    "personality",
    "conversation",
    "maxCalls",
    "enabled",
    "profiles",
    "routing",
    "repairProfile",
    "repairLadder",
    "draftWorkers",
    "draftPartitions",
    "draftReviewers",
    "routes",
    "provider",
    "credentials",
    "secrets",
    "backupModel",
    "agent",
    "model",
    "paths",
    "createPaths",
    "deletePaths",
    "repairBaseline",
    "revisions",
    "explore",
    "buildRepair",
    "securityUpdate",
    "codeFix",
    "knowledge",
    "contextPaths",
    "workflows",
    "check",
    "image",
    "githubIssues",
    "publicIntake",
    "planCheckbox",
    "autoLabel",
    "notify",
    "linked",
    "tracking",
    "acceptDispatch",
    "notifications",
    "diagnostics",
    "maxAttempts",
    "perReporter",
    "codeOwners",
    "upstream",
    "trustedSpecBots",
  ];
  ok(Object.keys(c).every((k) => keys.includes(k)));
  const {
    repo,
    repoId,
    installation,
    owners,
    mode,
    maxCalls,
    enabled,
    provider = "command-code",
    model,
    githubIssues = true,
    publicIntake = false,
    notify = "none",
    autoLabel = "",
    image = "",
    maxAttempts = 2,
    perReporter = 3,
    codeOwners = false,
  } = c;
  ok(
    typeof repo === "string" &&
      /^[a-z0-9-]+\/[a-z0-9_-][a-z0-9._-]*$/i.test(repo) &&
      positiveId(repoId) &&
      positiveId(installation),
  );
  ok(Array.isArray(owners) && owners.length && owners.length <= 100 && owners.every(positiveId));
  ok(mode === "triage" || mode === "approval" || mode === "automatic");
  if (c.conversation !== undefined) ok(githubIssues);
  ok(c.planCheckbox === undefined || typeof c.planCheckbox === "boolean");
  if (c.planCheckbox) ok(mode === "approval" && githubIssues);
  ok(
    positiveId(maxCalls) &&
      maxCalls <= 1000 &&
      positiveId(maxAttempts) &&
      maxAttempts <= 5 &&
      positiveId(perReporter) &&
      perReporter <= 100,
  );
  ok(
    typeof enabled === "boolean" &&
      typeof githubIssues === "boolean" &&
      typeof publicIntake === "boolean" &&
      typeof codeOwners === "boolean",
  );
  ok(typeof provider === "string" && (model === undefined || typeof model === "string"));
  ok(notify === "none" || notify === "slack" || notify === "mattermost" || notify === "webhook");
  const paths = texts(c.paths ?? []),
    check = texts(c.check ?? []);
  ok(
    paths.length <= (mode === "approval" ? 20 : 8) &&
      new Set(paths).size === paths.length &&
      paths.every(
        (p) => /^[\w-][\w./-]*$/.test(p) && !p.split("/").some((s) => !s || s.startsWith(".")),
      ),
  );
  ok(typeof image === "string" && typeof autoLabel === "string");
  const contextPaths = texts(c.contextPaths ?? []);
  if (c.planCheckbox && !contextPaths.length)
    throw new Error("planCheckbox requires at least one contextPaths entry.");
  ok(
    contextPaths.length <= 8 &&
      new Set(contextPaths).size === contextPaths.length &&
      contextPaths.every(
        (path) =>
          /^[\w-][\w./-]*$/.test(path) &&
          !path
            .replace(/\/$/, "")
            .split("/")
            .some((part) => !part || part.startsWith(".")),
      ),
  );
  const revisions = c.revisions ?? 0;
  ok(
    typeof revisions === "number" &&
      Number.isSafeInteger(revisions) &&
      revisions >= 0 &&
      revisions <= 2 &&
      (!revisions || (mode === "approval" && !c.draftWorkers && maxCalls > revisions)),
  );
  const explore = c.explore ?? 0,
    buildRepair = c.buildRepair ?? false;
  ok(
    typeof explore === "number" &&
      Number.isSafeInteger(explore) &&
      explore >= 0 &&
      explore <= 4 &&
      (!explore ||
        (mode === "approval" &&
          contextPaths.length &&
          !c.draftWorkers &&
          maxCalls >= 1 + explore + revisions)),
  );
  ok(typeof buildRepair === "boolean" && (!buildRepair || revisions > 0));
  const createPaths = texts(c.createPaths ?? []);
  const deletePaths = texts(c.deletePaths ?? []);
  ok(
    !deletePaths.length ||
      (mode === "approval" &&
        new Set(deletePaths).size === deletePaths.length &&
        deletePaths.every((path) => paths.includes(path) && !createPaths.includes(path))),
  );
  const repairBaseline = c.repairBaseline ?? false;
  ok(
    typeof repairBaseline === "boolean" &&
      (!repairBaseline || mode === "approval") &&
      (!createPaths.length || mode === "approval") &&
      new Set(createPaths).size === createPaths.length &&
      createPaths.every((p) => paths.includes(p)),
  );
  if (codeOwners) ok(paths.length);
  if (mode !== "triage")
    ok(paths.length && check.length && /^[a-z0-9][\w./:-]*@sha256:[a-f0-9]{64}$/.test(image));
  if (mode === "automatic") {
    ok(/^[a-z][a-z0-9:-]{1,50}$/.test(autoLabel));
    ok(![...issueTypes, watchLabel, stopLabel].includes(autoLabel));
  }
  let upstream: { repo: string; base: string; head: string } | undefined;
  if (c.upstream !== undefined) {
    const u = object(c.upstream);
    ok(
      Object.keys(u).length === 3 &&
        typeof u.repo === "string" &&
        /^[a-z0-9-]+\/[a-z0-9_-][a-z0-9._-]*$/i.test(u.repo) &&
        typeof u.base === "string" &&
        typeof u.head === "string" &&
        /^[a-f0-9]{40}$/.test(u.base) &&
        /^[a-f0-9]{40}$/.test(u.head) &&
        u.base !== u.head,
    );
    upstream = { repo: u.repo, base: u.base, head: u.head };
  }
  const { base, profiles } = gatewayModels(provider, model, c);
  const routes = object(c.routes === undefined ? {} : c.routes);
  ok(Object.keys(routes).every((name) => ["triage", "draft"].includes(name) || isTask(name)));
  ok(c.notifications === undefined || notify === "none");
  const knowledge = c.knowledge === undefined ? undefined : knowledgeConfig(c.knowledge);
  if (knowledge?.references.some((r) => r.ownerId))
    ok(!publicIntake && mode !== "automatic" && !c.acceptDispatch);
  const fix = c.codeFix === undefined ? undefined : codeFix(c.codeFix);
  if (fix) ok(c.securityUpdate === undefined && paths.includes(fix.path));
  if (c.securityUpdate !== undefined || fix)
    ok(
      mode === "approval" &&
        (fix ||
          securityPaths(securityRule(c.securityUpdate)).every((path) => paths.includes(path))) &&
        !publicIntake &&
        !c.draftWorkers &&
        !c.draftReviewers &&
        !c.linked &&
        !c.acceptDispatch,
    );
  const specBots = c.trustedSpecBots === undefined ? undefined : trustedSpecBots(c.trustedSpecBots);
  const tracking = trackingConfig(c.tracking, repoId);
  if (tracking.templates.length) ok(!fix && !c.securityUpdate && githubIssues);
  const repairProfile =
    c.repairProfile === undefined ? undefined : select(profiles, c.repairProfile);
  if (repairProfile) ok(revisions > 0 && !c.draftReviewers);
  let repairLadder: GatewayProfile[] | undefined;
  if (c.repairLadder !== undefined) {
    const names = texts(c.repairLadder);
    ok(
      revisions > 0 &&
        names.length === revisions &&
        !repairProfile &&
        !c.draftReviewers &&
        !fix &&
        !c.securityUpdate,
    );
    repairLadder = names.map((name) => select(profiles, name));
  }
  const result = {
    ...(repairLadder ? { repairLadder } : {}),
    ...(repairProfile ? { repairProfile } : {}),
    ...(specBots ? { trustedSpecBots: specBots } : {}),
    ...(c.tracking === undefined ? {} : { tracking }),
    ...(fix ? { codeFix: fix } : {}),
    ...(c.securityUpdate !== undefined ? { securityUpdate: securityRule(c.securityUpdate) } : {}),
    ...(c.notifications !== undefined
      ? { notifications: destinations(c.notifications, tracking.destinations) }
      : {}),
    ...(c.linked !== undefined ? { linked: linkedConfig(c.linked, repoId, tracking) } : {}),
    ...(c.acceptDispatch !== undefined
      ? { acceptDispatch: incoming(c.acceptDispatch, tracking.incomingRules) }
      : {}),
    ...(c.diagnostics !== undefined ? { diagnostics: diagnosticProfiles(c.diagnostics) } : {}),
    upstream,
    repo,
    repoId,
    installation,
    owners: owners as number[],
    ...(c.conversation === undefined ? {} : { conversation: conversationPolicy(c.conversation) }),
    ...(c.personality === undefined ? {} : { personality: readPersonality(c.personality) }),
    mode,
    maxCalls,
    enabled,
    route: base,
    ...(c.routing === undefined ? {} : { routing: routingPolicy(c.routing, profiles) }),
    paths,
    ...(knowledge ? { knowledge } : {}),
    ...(contextPaths.length ? { contextPaths } : {}),
    ...(explore ? { explore } : {}),
    ...(buildRepair ? { buildRepair } : {}),
    ...(revisions ? { revisions } : {}),
    ...(deletePaths.length ? { deletePaths } : {}),
    ...(createPaths.length ? { createPaths } : {}),
    ...(repairBaseline ? { repairBaseline } : {}),
    ...(c.workflows !== undefined
      ? { workflow: workflowFor(c.workflows, paths, contextPaths) }
      : {}),
    check,
    image,
    ...(githubIssues ? {} : { githubIssues: false }),
    publicIntake,
    ...(c.planCheckbox ? { planCheckbox: true } : {}),
    autoLabel,
    notify,
    maxAttempts,
    perReporter,
    codeOwners,
  };
  const overrides: Partial<Record<Task, GatewayProfile>> = {};
  for (const [task, name] of Object.entries(routes))
    if (isTask(task)) overrides[task] = select(profiles, name);
  const selected = {
    ...overrides,
    triage: select(profiles, routes.triage),
    draft: select(profiles, routes.draft),
  };
  if (repairProfile) ok(repairProfile.profile !== selected.draft.profile);
  if (repairLadder) {
    const sequence = [selected.draft, ...repairLadder];
    ok(new Set(sequence.map((p) => `${p.provider}/${p.model}`)).size === sequence.length);
    for (const p of sequence)
      ok(
        !("backupModel" in p && p.backupModel) &&
          !Object.hasOwn(result.routing?.fallbacks ?? {}, p.profile),
      );
  }
  const names = c.draftWorkers;
  if (names !== undefined)
    ok(
      mode !== "triage" &&
        Array.isArray(names) &&
        names.length >= 1 &&
        names.length <= 2 &&
        maxCalls >= names.length + 2 &&
        new Set([...names, selected.draft.profile]).size === names.length + 1,
    );
  const draftWorkers = names?.map((name: unknown) => select(profiles, name));
  let draftPartitions: string[][] | undefined;
  if (c.draftPartitions !== undefined) {
    ok(
      mode === "approval" &&
        draftWorkers &&
        Array.isArray(c.draftPartitions) &&
        c.draftPartitions.length === 1 + draftWorkers.length &&
        !createPaths.length &&
        !deletePaths.length &&
        !c.knowledge &&
        !contextPaths.length &&
        !c.workflows,
    );
    draftPartitions = c.draftPartitions.map(texts);
    const owned = draftPartitions.flat();
    ok(
      draftPartitions.every((group) => group.length) &&
        owned.length === paths.length &&
        new Set(owned).size === owned.length &&
        paths.every((p) => owned.includes(p)),
    );
  }
  const reviewers = c.draftReviewers;
  if (reviewers !== undefined)
    ok(
      mode === "approval" &&
        !draftWorkers &&
        Array.isArray(reviewers) &&
        [2, 3].includes(reviewers.length) &&
        new Set([...reviewers, selected.draft.profile]).size === reviewers.length + 1 &&
        maxCalls >= explore + (1 + revisions) * (1 + reviewers.length),
    );
  const draftReviewers = reviewers?.map((name: unknown) => select(profiles, name));
  const revision = digest(
    draftReviewers
      ? { ...result, routes: selected, draftReviewers }
      : draftWorkers
        ? {
            ...result,
            routes: selected,
            draftWorkers,
            ...(draftPartitions ? { draftPartitions } : {}),
          }
        : !Object.keys(overrides).length &&
            selected.triage.profile === "default" &&
            selected.draft.profile === "default"
          ? result
          : { ...result, routes: selected },
  );
  return {
    ...result,
    tracking,
    draftWorkers,
    draftPartitions,
    draftReviewers,
    routes: selected,
    tenant: `${installation}/${repoId}`,
    revision,
  };
}
export type Policy = ReturnType<typeof policy>;
