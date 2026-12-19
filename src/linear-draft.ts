import { policy } from "./automation/policy.ts";
import { secret } from "./connectors/http.ts";
import { draftSource } from "./connectors/source.ts";
import type { draft } from "./drafts/index.ts";
import { mintAppToken, revokeAppToken } from "./github/app.ts";
import { object, requireValue as ok, positiveId, Rest } from "./github/rest.ts";
import { hostedDraft } from "./hosted-draft.ts";
import { chat, route } from "./review.ts";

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
    if (writer) await revokeAppToken(writer, request);
  }
}
