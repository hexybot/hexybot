import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { requireValue as ok } from "../github/rest.ts";
import type { SearchMonitor } from "../knowledge/search.ts";
import { browsePolicy, repositoryList } from "./admin-ui.ts";
import { frontDoor, signInPage } from "./front-door.ts";
import { repositoryGateway, serve } from "./gateway.ts";
import { DatabasePool, jobSlots, wakeQueue } from "./gateway-resources.ts";
import { hosting } from "./hosting.ts";
import { decisions } from "./inbox.ts";
import { hint } from "./linked.ts";
import { gatewayControl, gatewayMcp } from "./mcp-gateway.ts";
import { githubLogin } from "./operator-login.ts";
import { policy } from "./policy.ts";
import { Queue } from "./queue.ts";
import { githubDelivery, receiveVerified } from "./service.ts";

function repositorySettings(source: NodeJS.ProcessEnv) {
  const settings = new Map<string, NodeJS.ProcessEnv>();
  for (const [key, value] of Object.entries(source)) {
    const match = /^HEXYBOT_REPO_([A-Z][A-Z0-9]{0,30})__(.+)$/.exec(key);
    if (!match?.[1] || !match[2] || value === undefined) continue;
    const env = settings.get(match[1]) ?? Object.create(null);
    env[match[2]] = value;
    settings.set(match[1], env);
  }
  return settings;
}
function environment(source: NodeJS.ProcessEnv, env: NodeJS.ProcessEnv = Object.create(null)) {
  ok(!env.HEXYBOT_DASHBOARD_PASSWORD);
  for (const key of [
    "HEXYBOT_APP_ID",
    "HEXYBOT_PRIVATE_KEY",
    "HEXYBOT_WEBHOOK_SECRET",
    "HEXYBOT_PORT",
    "HEXYBOT_CONTAINER",
  ])
    env[key] = source[key];
  env.HEXYBOT_WORKERS ??= source.HEXYBOT_WORKERS;
  if (
    source.HEXYBOT_DASHBOARD_ORIGIN &&
    !env.HEXYBOT_DASHBOARD_ORIGIN &&
    env.HEXYBOT_DASHBOARD_ENABLED !== "false"
  ) {
    env.HEXYBOT_DASHBOARD_ORIGIN = source.HEXYBOT_DASHBOARD_ORIGIN;
    env.HEXYBOT_DASHBOARD_ADMIN ??= source.HEXYBOT_DASHBOARD_ADMIN;
  }
  if (env.HEXYBOT_DASHBOARD_ORIGIN) {
    env.HEXYBOT_GITHUB_CLIENT_ID = source.HEXYBOT_GITHUB_CLIENT_ID;
    env.HEXYBOT_GITHUB_CLIENT_SECRET = source.HEXYBOT_GITHUB_CLIENT_SECRET;
  }
  return env;
}

// Check the method and path before reading a hosted grant or policy from disk.
function dedicatedRoute(method: string | undefined, url: string | undefined) {
  if (method === "GET")
    return (
      url?.split("?", 1)[0] === "/operator/callback" ||
      [
        "/operator",
        "/operator/login",
        "/operator/checks",
        "/operator/traces",
        "/operator/codex",
      ].includes(url ?? "")
    );
  return (
    method === "POST" &&
    ["/operator", "/operator/logout", "/operator/codex", "/dispatch"].includes(url ?? "")
  );
}

export function multiGateway(
  config: string,
  data: string,
  source: NodeJS.ProcessEnv,
  request: typeof fetch = fetch,
  admit?: (installation: number, repoId: number) => boolean,
  knowledgeMonitor?: (
    installation: number,
    repoId: number,
    pull?: number,
  ) => SearchMonitor | undefined,
) {
  const files = readdirSync(config)
    .filter((name) => name.endsWith(".json"))
    .sort();
  ok(files.length > 0);
  let ledger: DatabaseSync | undefined;
  const pool = new DatabasePool(
    Number(source.HEXYBOT_MAX_OPEN_DATABASES ?? 32),
    Number(source.HEXYBOT_IDLE_MINUTES ?? 15),
  );
  const run = jobSlots(Number(source.HEXYBOT_GLOBAL_WORKERS ?? 5));
  const origin = source.HEXYBOT_DASHBOARD_ORIGIN;
  const login = origin
    ? githubLogin(
        undefined,
        origin,
        source.HEXYBOT_GITHUB_CLIENT_ID ?? "",
        source.HEXYBOT_GITHUB_CLIENT_SECRET ?? "",
        request,
      )
    : undefined;
  type Route = { site: ReturnType<typeof repositoryGateway>; current: () => boolean };
  const shared = new Map<number, Route>();
  const settings = repositorySettings(source);
  const resolve = hosting(source, !!admit);
  let organization: string | undefined;
  const ids = new Set<number>();
  const names = new Set<string>();
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const queues: Queue[] = [];
  const sites: ReturnType<typeof repositoryGateway>[] = [];
  const hosts = new Map<string, Route>();
  const records = new Map<
    string,
    {
      q: Queue;
      current: () => boolean;
      hasLinks: () => boolean;
      site: ReturnType<typeof repositoryGateway>;
    }
  >();
  const mcp = gatewayMcp(source.HEXYBOT_MCP_GRANTS, records);
  const control = gatewayControl(source.HEXYBOT_CONTROL_GRANTS, records);
  try {
    for (const file of files) {
      ok(/^[a-z][a-z0-9]{0,30}\.json$/.test(file));
      const path = join(config, file);
      const read = () => {
        ok(statSync(path).size <= 1048576);
        return policy(JSON.parse(readFileSync(path, "utf8")));
      };
      const p = read();
      ok(!ids.has(p.repoId) && !names.has(p.repo.toLowerCase()));
      ids.add(p.repoId);
      names.add(p.repo.toLowerCase());
      const local = settings.get(file.slice(0, -5).toUpperCase()) ?? Object.create(null);
      const identity = `${p.installation}/${p.repo.split("/")[0]?.toLowerCase()}`;
      organization ??= identity;
      if (!admit && organization !== identity)
        throw new Error(
          "Self-hosting supports one GitHub organization and installation per gateway.",
        );
      resolve(p.installation, local, p.repoId);
      const current = () => {
        try {
          return (
            (!admit || admit(p.installation, p.repoId) === true) && read().revision === p.revision
          );
        } catch {
          return false;
        }
      };
      const env = environment(source, local);
      const database = join(data, `${p.installation}-${p.repoId}.sqlite`);
      const q = new Queue(database, p, env.HEXYBOT_STATE_SECRET ?? "", pool);
      queues.push(q);
      const useShared = login && origin === env.HEXYBOT_DASHBOARD_ORIGIN;
      const due = wakeQueue(q, database);
      const budget = source["HEXYBOT_INSTALLATION_" + p.installation + "__HEXYBOT_SEARCH_BUDGET"];
      if (budget !== undefined) {
        ok(budget.trim());
        env.HEXYBOT_SEARCH_BUDGET = budget;
        ledger ??= new DatabaseSync(join(data, "search-spend.sqlite"));
      }
      const site = repositoryGateway(q, current, env, {
        ledger: budget ? ledger : undefined,
        knowledgeMonitor: (pull) => knowledgeMonitor?.(p.installation, p.repoId, pull),
        run,
        login: useShared ? login : undefined,
        due,
      });
      sites.push(site);
      records.set(p.tenant, { q, current, site, hasLinks: () => due("linked") });
      if (useShared) shared.set(p.repoId, { site, current });
      else if (env.HEXYBOT_DASHBOARD_ORIGIN) {
        const host = new URL(env.HEXYBOT_DASHBOARD_ORIGIN).host;
        ok(!hosts.has(host));
        hosts.set(host, { site, current });
      }
    }
  } catch (error) {
    for (const q of queues) q.close();
    ledger?.close();
    pool.evict(Infinity);
    throw error;
  }
  const secret = source.HEXYBOT_WEBHOOK_SECRET ?? "";
  const server = createServer(
    { requestTimeout: 15000, headersTimeout: 10000 },
    async (req, res) => {
      try {
        if (req.url === "/mcp" && mcp) {
          await mcp(req, res);
          return;
        }
        if (req.url === "/control" && control) {
          await control(req, res);
          return;
        }
        const dashboardHost = !!(origin && login && req.headers.host === new URL(origin).host);
        if (frontDoor(req, res, login?.entry(req) ?? false)) return;
        if (req.method !== "POST" || req.url !== "/github") {
          if (dashboardHost && login) {
            const match = req.url?.match(
              /^\/operator\/r\/([1-9]\d*)(?:\/(?:codex|checks|traces))?$/,
            );
            if (match) {
              const selected = shared.get(Number(match[1]));
              if (selected && (!admit || selected.current())) {
                await selected.site.handle(req, res);
                return;
              }
              res.writeHead(404).end();
              return;
            }
            if (
              !["/operator", "/operator/login", "/operator/logout", "/operator/callback"].includes(
                req.url?.split("?")[0] ?? "",
              )
            ) {
              res.writeHead(404).end();
              return;
            }
            const session = await login.authorize(req, res);
            if (!session) return;
            try {
              const discover = req.url === "/operator?discover=1";
              const list = await login.inventory(
                session.id,
                queues
                  .filter((q) => shared.has(q.p.repoId) && records.get(q.p.tenant)?.current())
                  .map((q) => q.p),
                discover ? ids : undefined,
              );
              const waiting: ReturnType<typeof decisions> = [];
              const repositories = list.allowed.flatMap(({ installation, repoId }) => {
                const record = records.get(`${installation}/${repoId}`);
                if (!record?.current()) return [];
                const { q } = record;
                const { repo, enabled, mode, maxCalls } = q.p;
                waiting.push(...decisions(q));
                return [
                  { repoId, repo, enabled, mode, maxCalls, paused: q.stopped(), calls: q.cost() },
                ];
              });
              res
                .writeHead(200, {
                  "Cache-Control": "no-store",
                  "Content-Type": "text/html; charset=utf-8",
                  "Content-Security-Policy": browsePolicy,
                })
                .end(repositoryList(repositories, discover ? list.missing : undefined, waiting));
            } catch {
              res
                .writeHead(503, { "Content-Type": "text/html; charset=utf-8" })
                .end(
                  signInPage(
                    req.headers.host ?? "",
                    "Could not load repositories. Check GitHub access and try again.",
                  ),
                );
            }
            return;
          }
          const site = hosts.get(req.headers.host ?? "");
          if (site && req.method === "GET" && req.url?.split("?", 1)[0] === "/") {
            await site.site.handle(req, res);
            return;
          }
          if (!site || (admit && (!dedicatedRoute(req.method, req.url) || !site.current()))) {
            res.writeHead(404).end();
            return;
          }
          await site.site.handle(req, res);
          return;
        }
        const chunks: Buffer[] = [];
        let length = 0;
        for await (const chunk of req) {
          length += chunk.length;
          ok(length <= 1048576);
          chunks.push(chunk);
        }
        const body = Buffer.concat(chunks);
        const signature = String(req.headers["x-hub-signature-256"]);
        const event = String(req.headers["x-github-event"]);
        const delivery = githubDelivery(event, body, signature, secret);
        if (!delivery) {
          res.writeHead(204).end();
          return;
        }
        const { installation } = delivery;
        if (delivery.kind === "installation") {
          const targets = [...records.values()].filter(
            (target) => target.q.p.installation === installation && target.current(),
          );
          for (const { q } of targets) receiveVerified(q, delivery);
          if (!targets.length) {
            res.writeHead(204).end();
            return;
          }
        } else {
          const target = records.get(`${installation}/${delivery.repoId}`);
          if (!target?.current()) {
            res.writeHead(204).end();
            return;
          }
          if (receiveVerified(target.q, delivery, target.site.signal)) target.site.drain();
          if (delivery.kind === "work" && event !== "issue_comment") {
            for (const other of records.values()) {
              if (target === other || !other.hasLinks() || !other.current()) continue;
              if (hint(other.q, event, delivery.data)) other.site.signal();
            }
          }
        }
        res.writeHead(202).end();
      } catch {
        res.writeHead(400).end();
      }
    },
  );
  const sweep = setInterval(() => pool.evict(), 30000).unref();
  return {
    pool,
    server,
    queues,
    run: () => serve(server, sites),
    async close() {
      clearInterval(sweep);
      await Promise.all([
        new Promise<void>((resolve) => server.close(() => resolve())),
        ...sites.map((site) => site.stop()),
      ]);
      for (const q of queues) q.close();
      ledger?.close();
    },
  };
}
