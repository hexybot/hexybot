import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { object, requireValue as ok } from "../github/rest.ts";
import { repositoryGateway, serve } from "./gateway.ts";
import { hint } from "./linked.ts";
import { policy } from "./policy.ts";
import { Queue } from "./queue.ts";
import { receive, verifyDelivery } from "./service.ts";

function environment(source: NodeJS.ProcessEnv, alias: string) {
  const env: NodeJS.ProcessEnv = Object.create(null);
  const prefix = `HEXYBOT_REPO_${alias.toUpperCase()}__`;
  for (const [key, value] of Object.entries(source)) {
    if (key.startsWith(prefix) && value !== undefined) env[key.slice(prefix.length)] = value;
  }
  ok(!env.HEXYBOT_DASHBOARD_PASSWORD);
  for (const key of [
    "HEXYBOT_APP_ID",
    "HEXYBOT_PRIVATE_KEY",
    "HEXYBOT_WEBHOOK_SECRET",
    "HEXYBOT_PORT",
    "HEXYBOT_CONTAINER",
  ])
    env[key] = source[key];
  if (env.HEXYBOT_DASHBOARD_ORIGIN) {
    env.HEXYBOT_GITHUB_CLIENT_ID = source.HEXYBOT_GITHUB_CLIENT_ID;
    env.HEXYBOT_GITHUB_CLIENT_SECRET = source.HEXYBOT_GITHUB_CLIENT_SECRET;
  }
  return env;
}

export function multiGateway(config: string, data: string, source: NodeJS.ProcessEnv) {
  const files = readdirSync(config)
    .filter((name) => name.endsWith(".json"))
    .sort();
  ok(files.length > 0 && files.length <= 100);
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const queues: Queue[] = [];
  const sites: ReturnType<typeof repositoryGateway>[] = [];
  const hosts = new Map<string, ReturnType<typeof repositoryGateway>>();
  const records = new Map<
    string,
    { q: Queue; current: () => boolean; site: ReturnType<typeof repositoryGateway> }
  >();
  try {
    for (const file of files) {
      ok(/^[a-z][a-z0-9]{0,30}\.json$/.test(file));
      const path = join(config, file);
      const read = () => {
        ok(statSync(path).size <= 1048576);
        return policy(JSON.parse(readFileSync(path, "utf8")));
      };
      const p = read();
      ok(
        !queues.some(
          (q) => q.p.repoId === p.repoId || q.p.repo.toLowerCase() === p.repo.toLowerCase(),
        ),
      );
      const current = () => {
        try {
          return read().revision === p.revision;
        } catch {
          return false;
        }
      };
      const env = environment(source, file.slice(0, -5));
      const q = new Queue(
        join(data, `${p.installation}-${p.repoId}.sqlite`),
        p,
        env.HEXYBOT_STATE_SECRET ?? "",
      );
      queues.push(q);
      const site = repositoryGateway(q, current, env);
      sites.push(site);
      records.set(p.tenant, { q, current, site });
      if (env.HEXYBOT_DASHBOARD_ORIGIN) {
        const host = new URL(env.HEXYBOT_DASHBOARD_ORIGIN).host;
        ok(!hosts.has(host));
        hosts.set(host, site);
      }
    }
  } catch (error) {
    for (const q of queues) q.close();
    throw error;
  }
  const secret = source.HEXYBOT_WEBHOOK_SECRET ?? "";
  const server = createServer(
    { requestTimeout: 15000, headersTimeout: 10000 },
    async (req, res) => {
      try {
        if (req.method !== "POST" || req.url !== "/github") {
          const site = hosts.get(req.headers.host ?? "");
          if (!site) {
            res.writeHead(404).end();
            return;
          }
          await site.handle(req, res);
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
        const payload = verifyDelivery(body, signature, secret);
        if (event !== "ping") {
          const installation = object(payload.installation).id;
          const broadcast = event === "installation" || event === "installation_repositories";
          const targets = broadcast
            ? [...records.values()].filter((r) => r.q.p.installation === installation)
            : [records.get(`${installation}/${object(payload.repository).id}`)];
          ok(targets.length);
          for (const target of targets) {
            ok(target && (broadcast || target.current()));
            receive(target.q, event, body, signature, secret);
            if (!broadcast) {
              target.site.drain();
              target.site.signal();
            }
          }
          if (!broadcast) {
            for (const other of records.values()) {
              if (targets.includes(other) || !other.current()) continue;
              if (hint(other.q, event, payload)) other.site.signal();
            }
          }
        }
        res.writeHead(202).end();
      } catch {
        res.writeHead(400).end();
      }
    },
  );
  return {
    server,
    queues,
    run: () => serve(server, sites),
    async close() {
      await Promise.all([
        new Promise<void>((resolve) => server.close(() => resolve())),
        ...sites.map((site) => site.stop()),
      ]);
      for (const q of queues) q.close();
    },
  };
}
