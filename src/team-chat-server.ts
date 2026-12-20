import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { limit, secret } from "./connectors/http.ts";
import { shaPattern } from "./drafts/tree.ts";
import { requireValue as ok } from "./github/rest.ts";
import { chat as modelChat, route as modelRoute } from "./review.ts";
import { type QARequestResult, type TeamChatHooks, teamChatHub } from "./team-chat.ts";
import type { RepoTarget } from "./team-chat-ai.ts";
import {
  connectMattermostWebSocket,
  connectSlackSocketMode,
  type WebSocketFactory,
} from "./team-chat-transports.ts";
import { createGitHubPRInspector } from "./team-github.ts";

export type ServerOptions = {
  configPath: string;
  dbPath: string;
  port?: number;
  host?: string;
  env?: NodeJS.ProcessEnv;
  request?: typeof fetch;
  webSocket?: WebSocketFactory;
  hooks?: TeamChatHooks;
};

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    ok(size <= limit);
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
}

function makeSourceQALookup(sourcePath: string | undefined) {
  if (!sourcePath) return undefined;
  return (ticket: {
    organization: string;
    team: string;
    project: string;
    issue: string;
    scopeHash: string;
  }): QARequestResult => {
    const source = new DatabaseSync(sourcePath, { readOnly: true, timeout: 3000 });
    try {
      const rows = source
        .prepare(`SELECT q.build FROM qa_requests q JOIN source_jobs s USING(key)
    WHERE s.state='published' AND q.organization=? AND q.team=? AND q.project=? AND q.issue=? AND q.scopeHash=? LIMIT 2`)
        .all(ticket.organization, ticket.team, ticket.project, ticket.issue, ticket.scopeHash);
      if (rows.length === 1) return String(rows[0]?.build);
    } finally {
      source.close();
    }
  };
}

function makeOptionalEngine(env: NodeJS.ProcessEnv, request: typeof fetch) {
  const provider = env.CHAT_AI_PROVIDER;
  const key = env.CHAT_AI_KEY;
  if (!provider || !key) return undefined;
  const r = modelRoute(provider, env.CHAT_AI_MODEL || undefined);
  return modelChat(r, key, request, undefined, env);
}

function makeOptionalGitHubInspector(
  config: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
) {
  const ghCfg =
    config.github && typeof config.github === "object" && !Array.isArray(config.github)
      ? (config.github as Record<string, unknown>)
      : undefined;
  const tokenEnv =
    typeof ghCfg?.tokenEnv === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(ghCfg.tokenEnv)
      ? ghCfg.tokenEnv
      : "CHAT_GITHUB_TOKEN";
  const token = Object.hasOwn(env, tokenEnv) ? env[tokenEnv] : undefined;
  if (!token?.trim()) return undefined;
  return createGitHubPRInspector(token, request);
}

function resolveConfiguredRepos(config: Record<string, unknown>): RepoTarget[] | undefined {
  if (!Array.isArray(config.repos) || !config.repos.length) return undefined;
  const resolved: RepoTarget[] = [];
  for (const entry of config.repos.slice(0, 16)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.name !== "string" || typeof item.path !== "string" || !item.areas) continue;
    const ref = typeof item.ref === "string" && item.ref.trim() ? item.ref.trim() : "HEAD";
    if (!/^[A-Za-z0-9._/@^~-]{1,128}$/.test(ref) || ref.startsWith("-")) continue;
    let commit = typeof item.commit === "string" ? item.commit.trim() : "";
    if (!shaPattern.test(commit)) {
      try {
        commit = execFileSync(
          "git",
          [
            "--no-lazy-fetch",
            "--no-replace-objects",
            "-C",
            item.path,
            "rev-parse",
            "--verify",
            "--end-of-options",
            `${ref}^{commit}`,
          ],
          {
            stdio: ["pipe", "pipe", "pipe"],
          },
        )
          .toString()
          .trim();
      } catch {
        continue;
      }
    }
    if (shaPattern.test(commit)) {
      resolved.push({ name: item.name, path: item.path, commit, areas: item.areas });
    }
  }
  return resolved.length ? resolved : undefined;
}

export async function startTeamChatServer(options: ServerOptions) {
  const env = options.env ?? process.env;
  const request = options.request ?? fetch;
  const port = options.port ?? Number(env.CHAT_PORT ?? 8490);
  const host = options.host ?? "127.0.0.1";
  ok(options.configPath && options.dbPath && Number.isInteger(port) && port >= 0 && port <= 65535);
  const db = new DatabaseSync(options.dbPath, { timeout: 5000 });
  const rawConfig = JSON.parse(readFileSync(options.configPath, "utf8")) as Record<string, unknown>;
  const hooks: TeamChatHooks = {
    engine: options.hooks?.engine ?? makeOptionalEngine(env, request),
    repos: options.hooks?.repos ?? resolveConfiguredRepos(rawConfig),
    inspectPR: options.hooks?.inspectPR ?? makeOptionalGitHubInspector(rawConfig, env, request),
    resolveBuild: options.hooks?.resolveBuild,
    now: options.hooks?.now,
  };
  const hub = teamChatHub(
    db,
    rawConfig,
    env,
    request,
    makeSourceQALookup(env.CHAT_SOURCE_DB),
    hooks,
  );

  const run = async (poll = false) => {
    try {
      if (poll) await hub.poll();
      else await hub.drain();
    } catch {
      console.error("Team chat processing failed. Inspect the private queue.");
    }
  };

  const closers: (() => void)[] = [];
  for (const inst of hub.instances) {
    if (inst.config.provider === "slack" && inst.config.socketMode) {
      const appToken = secret(env, inst.config.appTokenEnv ?? "CHAT_SLACK_APP_TOKEN");
      const conn = await connectSlackSocketMode({
        appToken,
        request,
        webSocket: options.webSocket,
        onEvent: async (envelope) => {
          if (envelope.type === "events_api") {
            const stamp = String(Math.floor(Date.now() / 1000));
            const raw = JSON.stringify(envelope.payload);
            const signing = secret(env, inst.config.signingEnv ?? "CHAT_SIGNING");
            const { createHmac } = await import("node:crypto");
            const sig = `v0=${createHmac("sha256", signing).update(`v0:${stamp}:${raw}`).digest("hex")}`;
            inst.receive(raw, {
              "x-slack-request-timestamp": stamp,
              "x-slack-signature": sig,
            });
            void run();
          } else if (envelope.type === "interactive") {
            const stamp = String(Math.floor(Date.now() / 1000));
            const raw = new URLSearchParams({
              payload: JSON.stringify(envelope.payload),
            }).toString();
            const signing = secret(env, inst.config.signingEnv ?? "CHAT_SIGNING");
            const { createHmac } = await import("node:crypto");
            const sig = `v0=${createHmac("sha256", signing).update(`v0:${stamp}:${raw}`).digest("hex")}`;
            inst.receiveAction(raw, {
              "x-slack-request-timestamp": stamp,
              "x-slack-signature": sig,
            });
            void run();
          }
        },
        onError: () => console.error("Slack Socket Mode delivery error."),
      });
      closers.push(() => conn.close());
    }
    if (inst.config.provider === "mattermost" && inst.config.websocket) {
      const token = secret(env, inst.config.tokenEnv ?? "CHAT_TOKEN");
      const conn = connectMattermostWebSocket({
        origin: inst.config.origin,
        token,
        botId: inst.config.bot,
        webSocket: options.webSocket,
        onPost: async (post) => {
          if (inst.receiveWebSocketPost(post)) void run();
        },
        onError: () => console.error("Mattermost WebSocket delivery error."),
      });
      closers.push(() => conn.close());
    }
  }

  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const urlPath = (req.url ?? "").split("?")[0];
      if (req.method === "GET" && urlPath === "/healthz") {
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(hub.health()));
        return;
      }
      ok(req.method === "POST");
      const raw = await readBody(req);
      let result: unknown;
      if (urlPath === "/slack") {
        result = hub.receive("slack", raw, req.headers);
      } else if (urlPath === "/slack/actions") {
        result = hub.receiveAction("slack", raw, req.headers);
      } else if (urlPath === "/slack/commands") {
        result = hub.receiveSlashCommand(raw, req.headers);
      } else if (urlPath === "/mattermost") {
        result = hub.receive("mattermost", raw, req.headers);
      } else if (urlPath === "/mattermost/actions") {
        result = hub.receiveAction("mattermost", raw, req.headers);
      } else {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
      void run();
    } catch {
      res.writeHead(400).end();
    }
  };

  const server = createServer({ requestTimeout: 10000 }, handleRequest);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const pollTimer = setInterval(() => void run(true), 300000);
  const drainTimer = setInterval(() => void run(), 15000);
  pollTimer.unref();
  drainTimer.unref();
  await run();

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(pollTimer);
    clearInterval(drainTimer);
    for (const stop of closers) stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await run();
    db.close();
  }

  return { server, port: actualPort, hub, close };
}
