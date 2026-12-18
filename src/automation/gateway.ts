import { createServer } from "node:http";
import { mintAppToken } from "../github/app.ts";
import { requireValue as ok, positiveId } from "../github/rest.ts";
import { chat } from "../review.ts";
import type { Policy } from "./policy.ts";
import type { Queue } from "./queue.ts";
import { receive, work } from "./service.ts";

export async function installationToken(
  p: Policy,
  scope: "read" | "comment" | "draft" | "ci" | "dependencies",
  appId: number,
  pem: string,
  request: typeof fetch = fetch,
) {
  ok(positiveId(appId) && (scope !== "draft" || p.mode !== "triage"));
  const permissions: Record<string, "read" | "write"> =
    scope === "ci"
      ? { actions: "read" }
      : scope === "dependencies"
        ? { pull_requests: "read" }
        : scope === "draft"
          ? { contents: "write", pull_requests: "write" }
          : scope === "comment"
            ? { issues: "write" }
            : { issues: "read", contents: "read" };
  return mintAppToken(appId, p.installation, p.repoId, pem, permissions, request);
}

export async function gateway(q: Queue, current: () => boolean, env: NodeJS.ProcessEnv) {
  const { p } = q;
  const port = Number(env.HEXYBOT_PORT ?? 8484),
    appId = Number(env.HEXYBOT_APP_ID),
    pem = env.HEXYBOT_PRIVATE_KEY,
    secret = env.HEXYBOT_WEBHOOK_SECRET;
  ok(
    positiveId(port) &&
      port < 65536 &&
      positiveId(appId) &&
      pem &&
      secret &&
      secret.length >= 32 &&
      secret !== env.HEXYBOT_STATE_SECRET,
  );
  const makeEngine = (profile: typeof p.routes.triage) => {
    const key =
      profile.secret === "HEXYBOT_MODEL_KEY"
        ? profile.provider === "command-code"
          ? env.CMD_API_KEY
          : profile.provider === "openai"
            ? env.OPENAI_API_KEY
            : env.HEXYBOT_PI_API_KEY
        : env[profile.secret];
    return chat(profile, key ?? "");
  };
  const engine = makeEngine(p.routes.triage);
  const draftEngine = p.mode === "triage" ? undefined : makeEngine(p.routes.draft);
  const deps = {
    appId,
    current,
    notification: env.HEXYBOT_NOTIFY_URL,
    engine,
    draftEngine,
    workerEngines: p.draftWorkers?.map(makeEngine),
    token: (scope: "read" | "comment" | "draft" | "ci" | "dependencies") =>
      installationToken(p, scope, appId, pem),
  };
  let active: Promise<void> | undefined,
    stopping = false;
  function drain() {
    if (active || stopping) return;
    active = (async () => {
      while (!stopping && current() && (await work(q, deps))) {
        /* drain durable work in order */
      }
    })()
      .catch(() => {
        console.error("HexyBot worker stopped. Check policy and state access.");
      })
      .finally(() => {
        active = undefined;
      });
  }
  const server = createServer(
    { requestTimeout: 15000, headersTimeout: 10000 },
    async (req, res) => {
      if (req.method !== "POST" || req.url !== "/github") {
        res.writeHead(404).end();
        return;
      }
      try {
        const parts: Buffer[] = [];
        let length = 0;
        for await (const chunk of req) {
          length += chunk.length;
          ok(length <= 1048576);
          parts.push(chunk);
        }
        ok(current());
        receive(
          q,
          String(req.headers["x-github-event"]),
          Buffer.concat(parts),
          String(req.headers["x-hub-signature-256"]),
          secret,
        );
        res.writeHead(202).end();
        drain();
      } catch {
        res.writeHead(400).end();
      }
    },
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  console.log(`HexyBot listening on 127.0.0.1:${port}/github`);
  const tick = setInterval(drain, 5000);
  drain();
  await new Promise<void>((resolve) => {
    const halt = () => {
      stopping = true;
      clearInterval(tick);
      server.close(() => resolve());
    };
    process.once("SIGINT", halt);
    process.once("SIGTERM", halt);
  });
  await active;
}
