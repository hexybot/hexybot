import { policy } from "./automation/policy.ts";
import { secret } from "./connectors/http.ts";
import { draftSource } from "./connectors/source.ts";
import type { draft } from "./drafts/index.ts";
import { BuildFailure, RegressionObserved } from "./drafts/sandbox.ts";
import { AppInstallationAccessError, mintAppToken, revokeAppToken } from "./github/app.ts";
import { GitHubStatusError, object, requireValue as ok, positiveId, Rest } from "./github/rest.ts";
import { hostedDraft, QaEvidenceGoalLimit } from "./hosted-draft.ts";
import { chat, OutputLimitError, ReviewFailure, route } from "./review.ts";
import { TransientRequestError } from "./transient.ts";

type Options = {
  env: NodeJS.ProcessEnv;
  request?: typeof fetch;
  publish?: typeof draft;
  progress?: Parameters<typeof draft>[0]["progress"];
};

export async function linearDraft(
  input: unknown,
  approval: string | undefined,
  { env, request = fetch, publish, progress }: Options,
) {
  const config = object(input);
  ok(
    Object.keys(config).every((k) =>
      ["policy", "branch", "linear", "issue", "qaEvidence", "selectedFilesOnly"].includes(k),
    ),
  );
  const { branch, linear, issue, qaEvidence, selectedFilesOnly = false } = config;
  ok(
    typeof issue === "string" &&
      typeof branch === "string" &&
      branch.length > 0 &&
      typeof selectedFilesOnly === "boolean",
  );
  ok(qaEvidence === undefined || typeof qaEvidence === "string");
  ok(approval === undefined || /^[a-f0-9]{64}$/.test(approval));
  const tracker = object(linear);
  ok(
    Object.keys(tracker).every((k) =>
      ["tenant", "scope", "project", "states", "oauth", "teamVisibility"].includes(k),
    ),
  );
  ok(tracker.oauth === undefined || typeof tracker.oauth === "boolean");
  const p = policy(config.policy);
  const source = draftSource(
    issue,
    {
      HEXYBOT_SOURCE: "linear",
      HEXYBOT_TRACKERS: JSON.stringify({ linear: tracker }),
      HEXYBOT_LINEAR_READ: env.HEXYBOT_LINEAR_READ,
    },
    request,
  );
  const readToken = secret(env, "HEXYBOT_OPERATOR_TOKEN");
  const user = object((await new Rest(readToken, request).json("/user")).data);
  ok(user.type === "User" && typeof user.login === "string" && positiveId(user.id));
  let writer: string | undefined;
  try {
    return await hostedDraft({
      operator: { id: user.id, selectedFilesOnly },
      repo: p.repo,
      repoId: p.repoId,
      ref: `refs/heads/${branch}`,
      actor: user.login,
      triggeringActor: user.login,
      readToken,
      request,
      policy: config.policy,
      issue: source,
      qaEvidence,
      approval,
      progress,
      publish,
      // A trusted operator must preload the pinned image. The sandbox never pulls.
      prepareImage: async () => {},
      engine: (system, data, signal) =>
        chat(
          route(p.routes.draft.provider, p.routes.draft.model),
          secret(env, "HEXYBOT_DRAFT_MODEL_KEY"),
          request,
          undefined,
          env,
        )(system, data, signal),
      token: async () => {
        writer = await mintAppToken(
          Number(env.HEXYBOT_APP_ID),
          p.installation,
          p.repoId,
          env.HEXYBOT_APP_PRIVATE_KEY ?? "",
          { contents: "write", pull_requests: "write" },
          request,
        );
        return writer;
      },
    });
  } finally {
    if (writer) {
      try {
        await revokeAppToken(writer, request);
      } catch {
        console.warn(
          "GitHub App token revocation unconfirmed. Check installation access and existing drafts before retrying.",
        );
      }
    }
  }
}

// Never print provider messages, tracker content, sandbox output or stack traces.
export function linearDraftDiagnostic(error: unknown) {
  if (error instanceof AppInstallationAccessError)
    return "GitHub App access denied. Check installation permissions.";
  if (error instanceof GitHubStatusError)
    return "GitHub request rejected. Check repository access.";
  if (error instanceof QaEvidenceGoalLimit)
    return "Ticket and QA evidence exceed the draft size limit.";
  if (error instanceof OutputLimitError) return "Model output limit reached.";
  if (error instanceof ReviewFailure) return "Model request failed.";
  if (error instanceof BuildFailure || error instanceof RegressionObserved)
    return "Sandbox verification failed.";
  if (error instanceof DOMException && error.name === "TimeoutError") return "Request timed out.";
  if (error instanceof TransientRequestError) return "Temporary service failure.";
  return "Check settings, operator access, ticket eligibility and approval revision.";
}
