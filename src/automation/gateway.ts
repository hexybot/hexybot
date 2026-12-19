import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { codex, vault } from "../codex.ts";
import { acpEngine } from "../connectors/acp.ts";
import { claudeCode } from "../connectors/claude-code.ts";
import type { Recovery } from "../connectors/session.ts";
import { mintAppToken } from "../github/app.ts";
import { object, requireValue as ok, positiveId, Rest } from "../github/rest.ts";
import { SearchCache, type SearchMonitor } from "../knowledge/search.ts";
import { metered, ordered, withQuota } from "../provider-credentials.ts";
import { chat, type Usage } from "../review.ts";
import { actionsSecrets } from "./actions-secrets.ts";
import { browsePolicy, browseScript, head, navigation, pagePolicy, topBar } from "./admin-ui.ts";
import { agentRecovery } from "./agent-session.ts";
import { agentEntry, codexEntry, codexPanel } from "./codex-panel.ts";
import { authenticated, authorizeForm, dashboard, githubAdmin, operator } from "./dashboard.ts";
import { acceptDispatch } from "./dispatch.ts";
import { ExtensionPanel } from "./extensions.ts";
import { frontDoor } from "./front-door.ts";
import { gatewayConfig } from "./gateway-config.ts";
import { gatewayDraftFinished, gatewayFailure, gatewayStarted } from "./gateway-log.ts";
import { jobSlots } from "./gateway-resources.ts";
import { duePlans, hint } from "./linked.ts";
import { dispatchEngine, recordVerdict } from "./model-routing.ts";
import { type GatewayProfile, tasks } from "./models.ts";
import { githubLogin } from "./operator-login.ts";
import type { Policy } from "./policy.ts";
import { proxyPanel } from "./proxy-panel.ts";
import type { Job, Queue } from "./queue.ts";
import { githubDelivery, receiveVerified, work } from "./service.ts";
import { accounting } from "./usage.ts";

export async function installationToken(
  p: Policy,
  scope: "read" | "comment" | "draft" | "ci" | "dependencies" | "reply",
  appId: number,
  pem: string,
  request: typeof fetch = fetch,
) {
  ok(positiveId(appId) && (scope !== "draft" || p.mode !== "triage"));
  if (scope === "reply") ok(p.conversation?.inline);
  const permissions: Record<string, "read" | "write"> =
    scope === "reply"
      ? { pull_requests: "write" }
      : scope === "ci"
        ? { actions: "read" }
        : scope === "dependencies"
          ? { pull_requests: "read" }
          : scope === "draft"
            ? { contents: "write", pull_requests: "write" }
            : scope === "comment"
              ? { issues: "write" }
              : {
                  issues: "read",
                  contents: "read",
                  ...(p.mode !== "triage" ? { pull_requests: "read" as const } : {}),
                };
  return mintAppToken(appId, p.installation, p.repoId, pem, permissions, request);
}

export function repositoryGateway(
  q: Queue,
  current: () => boolean,
  env: NodeJS.ProcessEnv,
  shared?: {
    ledger?: import("node:sqlite").DatabaseSync;
    knowledgeMonitor?: (pull?: number) => SearchMonitor | undefined;
    run: ReturnType<typeof jobSlots>;
    login?: ReturnType<typeof githubLogin>;
    due: (kind?: "plans") => boolean;
  },
) {
  const { p } = q;
  const { port, workers } = gatewayConfig(env, p.tracking.workers);
  const appId = Number(env.HEXYBOT_APP_ID),
    pem = env.HEXYBOT_PRIVATE_KEY,
    secret = env.HEXYBOT_WEBHOOK_SECRET ?? "";
  ok(
    positiveId(appId) &&
      pem &&
      secret &&
      secret.length >= 32 &&
      secret !== env.HEXYBOT_STATE_SECRET,
  );
  const origin = env.HEXYBOT_DASHBOARD_ORIGIN;
  const client = env.HEXYBOT_GITHUB_CLIENT_ID;
  const clientSecret = env.HEXYBOT_GITHUB_CLIENT_SECRET;
  if (origin || client || clientSecret)
    ok(
      origin &&
        client &&
        clientSecret &&
        !env.HEXYBOT_DASHBOARD_PASSWORD &&
        ![secret, env.HEXYBOT_STATE_SECRET, env.HEXYBOT_CODEX_SECRET].includes(clientSecret),
    );
  const profiles = [
    ...Object.values(p.routes),
    p.repairProfile,
    ...(p.repairLadder ?? []),
    ...Object.values(p.routing?.fallbacks ?? {}).flat(),
    ...(p.draftWorkers ?? []),
    ...(p.draftReviewers ?? []),
  ];
  const providers = profiles.flatMap((profile) =>
    profile
      ? ["agent" in profile ? `${profile.provider}/${profile.profile}` : profile.provider]
      : [],
  );
  const publisher =
    env.HEXYBOT_GITHUB_ACTIONS_SECRETS === "true" &&
    env.HEXYBOT_DASHBOARD_ADMIN === "true" &&
    origin
      ? actionsSecrets(
          p,
          providers,
          profiles.flatMap((profile) =>
            profile?.secret ? (profile.secrets ?? [profile.secret]) : [],
          ),
          fetch,
          env.HEXYBOT_ACTIONS_ORG_REPOSITORIES?.split(",").map(Number),
        )
      : undefined;
  const root = shared?.login ? `/operator/r/${p.repoId}` : "/operator";
  const login =
    shared?.login ??
    (origin && client && clientSecret
      ? githubLogin(p, origin, client, clientSecret, fetch, publisher)
      : undefined);
  const bind = env.HEXYBOT_CONTAINER === "true" ? "0.0.0.0" : "127.0.0.1";
  ok(bind === "127.0.0.1" || !env.HEXYBOT_DASHBOARD_PASSWORD);
  const password = login ? randomBytes(32).toString("hex") : env.HEXYBOT_DASHBOARD_PASSWORD;
  if (password)
    ok(password.length >= 32 && password !== secret && password !== env.HEXYBOT_STATE_SECRET);
  const admin = env.HEXYBOT_DASHBOARD_ADMIN === "true";
  const price = Number(env.HEXYBOT_CALL_MICRO_USD ?? 0);
  ok(Number.isSafeInteger(price) && price >= 0 && price <= 100000000 && (!admin || password));
  env = { ...env };
  const proxies = proxyPanel(providers, env, {
    get db() {
      return q.db;
    },
    tenant: p.tenant,
    repo: p.repo,
  });
  const record = accounting(q, env.HEXYBOT_TOKEN_RATES);
  const extensions = env.HEXYBOT_KNOWLEDGE ? new ExtensionPanel(q, env, shared?.ledger) : undefined;
  const searchCache = extensions?.cache ?? new SearchCache();
  const dependencies = (job?: Job) => {
    const number = job?.payload.number;
    const monitor = shared?.knowledgeMonitor?.(
      job?.payload.pull && positiveId(number) ? number : undefined,
    );
    // A solo draft generates sequentially. Only its final response supplies the patch.
    let responseId: string | undefined;
    const makeEngine = (profile: GatewayProfile) =>
      job
        ? managedEngine(
            q,
            job,
            profile,
            env,
            (row) => {
              responseId = row;
            },
            extensions,
          )
        : gatewayEngine(profile, p.tenant, env, undefined, record);
    const taskEngines = Object.fromEntries(
      tasks.flatMap((task) => {
        const profile = p.routes[task];
        return profile ? [[task, makeEngine(profile)]] : [];
      }),
    );
    const engine = makeEngine(p.routes.triage);
    const draftEngine = p.mode === "triage" ? undefined : makeEngine(p.routes.draft);
    return {
      appId,
      current,
      env,
      searchCache: monitor ? searchCache.observe(monitor) : searchCache,
      extensions,
      notification: env.HEXYBOT_NOTIFY_URL,
      draftFinished: gatewayDraftFinished,
      engine,
      taskEngines,
      draftEngine,
      repairLadder: p.repairLadder?.map(makeEngine),
      responseId: () => responseId,
      verdict: job
        ? (result: "verified" | "regression") => recordVerdict(q, job, result)
        : undefined,
      repairEngine: p.repairProfile ? makeEngine(p.repairProfile) : undefined,
      reviewers: p.draftReviewers?.map(makeEngine),
      workerEngines: p.draftWorkers?.map(makeEngine),
      token: (scope: "read" | "comment" | "draft" | "ci" | "dependencies" | "reply") =>
        installationToken(p, scope, appId, pem),
    };
  };
  const initial = dependencies();
  const deps = dependencies;
  const localSlots = jobSlots(workers);
  const run = <T>(task: () => Promise<T>) => localSlots(() => (shared ? shared.run(task) : task()));
  const active = new Set<Promise<void>>();
  let stopping = false;
  function drain() {
    if (stopping) return;
    while (active.size < workers) {
      const worker = (async () => {
        while (await run(async () => !stopping && current() && work(q, deps))) {
          /* drain durable work in order */
        }
      })()
        .catch(() => {
          gatewayFailure("WORKER_STOPPED");
        })
        .finally(() => {
          active.delete(worker);
        });
      active.add(worker);
    }
  }
  const accounts = new Map<string, ReturnType<typeof codexEntry>>();
  if (admin && password) {
    ok(password !== env.HEXYBOT_CODEX_SECRET);
    for (const profile of profiles) {
      if (profile && "agent" in profile) {
        const id = `agent:${profile.profile}`;
        accounts.set(
          id,
          agentEntry(
            id,
            profile.provider,
            profile.model,
            () => {
              ok(current());
              q.reservePanelTest();
            },
            (...args) => gatewayEngine(profile, p.tenant, env)(...args),
          ),
        );
        continue;
      }
      if (!profile?.credentials || !env.HEXYBOT_CODEX_SECRET) continue;
      for (const [index, name] of profile.credentials.entries()) {
        const key = `${profile.provider.replace("oauth/", "")}:${name}`;
        const label =
          profile.profile +
          " · " +
          name +
          " · " +
          (index + 1) +
          " of " +
          profile.credentials.length;
        const entry = accounts.get(key);
        if (entry) {
          if (!entry.models?.includes(profile.model)) entry.models?.push(profile.model);
          if (!entry.label?.split(" / ").includes(label)) entry.label += ` / ${label}`;
        } else
          accounts.set(
            key,
            codexEntry(
              key,
              profile.model,
              vault(p.tenant, name, env.HEXYBOT_CODEX_SECRET, profile.provider),
              () => {
                ok(current());
                q.reservePanelTest();
              },
              [profile.model],
              label,
              env,
            ),
          );
      }
    }
  }
  const panel =
    admin && password
      ? codexPanel(
          password,
          [...accounts.values()],
          current,
          false,
          proxies,
          root,
          p.repo,
          !!extensions,
        )
      : undefined;
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const entry = login
      ? login.entry(req)
      : password && req.headers.host === `127.0.0.1:${port}`
        ? "local"
        : false;
    if (frontDoor(req, res, entry)) return;
    const protectedPath = req.url?.startsWith("/operator");
    const session =
      login && protectedPath ? await login.authorize(req, res, p, publisher) : undefined;
    if (login && protectedPath && !session) return;
    const authorization = session ? githubAdmin : req.headers.authorization;
    if (admin && session && req.method === "GET" && req.url === `${root}/checks`) {
      try {
        ok(current());
        const report = await session.inspect();
        ok(current());
        res
          .writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": browsePolicy,
          })
          .end(
            `${head("Review setup")}${topBar(true)}<div class="layout">${navigation(root, { models: true, checks: true, extensions: !!extensions, current: "checks" })}<main id="main"><div class="between"><h1>GitHub Actions setup</h1><a class="secondary" href="${root}/checks">Recheck</a></div>${report}</main></div>${browseScript}</html>`,
          );
      } catch {
        res
          .writeHead(503, { "Content-Type": "text/html; charset=utf-8" })
          .end(
            `${head("Review setup")}<h1>Could not verify the repository</h1><p>Check App permissions and sign in again.</p><a href="${root}">Return to overview</a></html>`,
          );
      }
      return;
    }
    if (
      extensions &&
      admin &&
      password &&
      req.method === "GET" &&
      req.url === root + "/traces" &&
      current() &&
      authenticated(session?.id ?? password, authorization)
    ) {
      res
        .writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          "Content-Disposition": "attachment; filename=hexybot-traces.json",
        })
        .end(JSON.stringify(extensions.traces()));
      return;
    }
    if (panel && req.url === `${root}/codex`) return panel.handle(req, res, session);
    if (password && admin && req.method === "POST" && req.url === root) {
      try {
        const host = origin ? new URL(origin).host : `127.0.0.1:${port}`;
        ok(
          req.headers.host === host &&
            req.headers.origin === (origin ?? `http://${host}`) &&
            req.headers["content-type"] === "application/x-www-form-urlencoded",
        );
        const parts: Buffer[] = [];
        let length = 0;
        for await (const part of req) {
          length += part.length;
          ok(length <= 8192);
          parts.push(part);
        }
        ok(current());
        const form = new URLSearchParams(Buffer.concat(parts).toString());
        const action = form.get("action") ?? "";
        if (
          extensions &&
          ["probe", "forget", "feedback", "promote", "revoke", "enable", "disable"].includes(action)
        ) {
          authorizeForm(q, session?.id ?? password, authorization, form);
          if (action === "probe") {
            const api = new Rest(await initial.token("read"), fetch);
            await extensions.verify(object((await api.json("/repos/" + p.repo)).data));
            ok(current() && p.enabled);
            await extensions.test(form.get("source") ?? "", fetch, initial.searchCache);
          } else extensions.change(form);
          res.writeHead(303, { Location: root + "#extensions", "Cache-Control": "no-store" }).end();
          return;
        }
        operator(q, session?.id ?? password, authorization, form);
        res.writeHead(303, { Location: root, "Cache-Control": "no-store" }).end();
      } catch {
        res
          .writeHead(403, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy": pagePolicy,
          })
          .end(
            `${head("Request rejected")}<main class="box group"><h1>Could not complete this action</h1><p>Check the latest status before trying again. The form may have expired, the job may have changed or the request may be invalid.</p><a class="primary" href="${root}">Refresh dashboard</a></main></html>`,
          );
      }
      return;
    }
    if (password && req.method === "GET" && req.url === root && current()) {
      const html = dashboard(q, session?.id ?? password, authorization, {
        admin,
        price,
        codex: !!panel,
        extensions,
        root,
      });
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "same-origin");
      if (!html) res.writeHead(401, { "WWW-Authenticate": 'Basic realm="HexyBot"' }).end();
      else
        res
          .writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": browsePolicy,
          })
          .end(html);
      return;
    }
    const peer = req.url === "/dispatch" && p.acceptDispatch?.length;
    if (req.method !== "POST" || (!peer && req.url !== "/github")) {
      res.writeHead(404).end();
      return;
    }
    try {
      const parts: Buffer[] = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        ok(length <= (peer ? 2048 : 1048576));
        parts.push(chunk);
      }
      if (peer) {
        ok(current());
        await acceptDispatch(
          q,
          Buffer.concat(parts).toString(),
          String(req.headers["x-hexybot-signature"]),
          env,
          () => initial.token("read"),
          fetch,
          current,
        );
      } else {
        const delivery = githubDelivery(
          String(req.headers["x-github-event"]),
          Buffer.concat(parts),
          String(req.headers["x-hub-signature-256"]),
          secret,
        );
        if (!delivery) {
          res.writeHead(204).end();
          return;
        }
        if (!current() || delivery.installation !== p.installation) {
          res.writeHead(204).end();
          return;
        }
        if (delivery.kind !== "installation" && delivery.repoId !== p.repoId) {
          const matched = delivery.kind === "work" && hint(q, delivery.event, delivery.data);
          if (matched) signal();
          res.writeHead(matched ? 202 : 204).end();
          return;
        }
        const job = receiveVerified(q, delivery, signal);
        res.writeHead(202).end();
        if (job) drain();
        return;
      }
      res.writeHead(202).end();
      drain();
    } catch {
      res.writeHead(400).end();
    }
  }
  let tracking: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined,
    again = false;
  const signal = () => {
    if (!timer && !stopping)
      timer = setTimeout(() => {
        timer = undefined;
        refresh();
      }, 250);
  };
  const refresh = () => {
    if (stopping || (shared && !shared.due("plans"))) return;
    if (tracking) {
      again = true;
      return;
    }
    tracking = run(async () => {
      if (stopping || !current() || q.stopped()) return;
      const reports = await duePlans(q, env, fetch, () => !stopping && current());
      if (reports.length) drain();
    })
      .catch(() => {
        gatewayFailure("LINKED_REFRESH_FAILED");
      })
      .finally(() => {
        tracking = undefined;
        if (again) {
          again = false;
          signal();
        }
      });
  };
  let poll: NodeJS.Timeout | undefined, tick: NodeJS.Timeout | undefined;
  return {
    handle,
    port,
    bind,
    drain,
    signal,
    start() {
      poll = setInterval(refresh, 30000);
      void refresh();
      const check = () => {
        if (!shared || shared.due()) drain();
      };
      tick = setInterval(check, 5000);
      check();
    },
    async stop() {
      stopping = true;
      clearInterval(tick);
      clearInterval(poll);
      clearTimeout(timer);
      panel?.close();
      await Promise.all([...active, tracking]);
    },
  };
}

export async function serve(server: Server, sites: ReturnType<typeof repositoryGateway>[]) {
  const first = sites[0];
  ok(first);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(first.port, first.bind, resolve);
  });
  gatewayStarted(first.port, sites.length);
  for (const site of sites) site.start();
  await new Promise<void>((resolve) => {
    const halt = () => {
      process.off("SIGINT", halt);
      process.off("SIGTERM", halt);
      resolve();
    };
    process.once("SIGINT", halt);
    process.once("SIGTERM", halt);
  });
}

export async function gateway(q: Queue, current: () => boolean, env: NodeJS.ProcessEnv) {
  const site = repositoryGateway(q, current, env);
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, site.handle);
  try {
    await serve(server, [site]);
  } finally {
    await Promise.all([site.stop(), new Promise<void>((resolve) => server.close(() => resolve()))]);
  }
}

export function gatewayEngine(
  profile: GatewayProfile,
  tenant: string,
  env: NodeJS.ProcessEnv,
  recovery?: Recovery,
  record?: Usage,
  observe?: (headers: Headers) => void,
) {
  if (profile.credentials) {
    const secret = env.HEXYBOT_CODEX_SECRET;
    ok(secret && secret !== env.HEXYBOT_STATE_SECRET && secret !== env.HEXYBOT_WEBHOOK_SECRET);
    return codex(
      profile.model,
      profile.credentials.map((name) => vault(tenant, name, secret, profile.provider)),
      observe,
      (input, output) => record?.(profile, input, output),
      env,
    );
  }
  if (profile.provider === "claude-code")
    return claudeCode(profile.agent, profile.model, profile.profile, env);
  if ("agent" in profile)
    return acpEngine(
      { ...profile.agent, args: ["acp"], model: profile.model, proxyProfile: profile.profile },
      env,
      recovery,
    );
  const engines = (profile.secrets ?? [profile.secret]).map((name) => {
    const key =
      name === "HEXYBOT_MODEL_KEY"
        ? profile.provider === "command-code"
          ? env.CMD_API_KEY
          : profile.provider === "openai"
            ? env.OPENAI_API_KEY
            : env.HEXYBOT_PI_API_KEY
        : env[name];
    ok(key?.trim() && key);
    if (observe)
      return withQuota(
        (request) => chat(profile, key, request, record, env),
        fetch,
        profile.provider,
        observe,
      );
    return metered(profile, (model, request) =>
      chat({ ...profile, model }, key, request, record, env),
    );
  });
  return ordered(engines);
}

export function managedEngine(
  q: Queue,
  job: Job,
  profile: GatewayProfile,
  env: NodeJS.ProcessEnv,
  onResponse?: (row: string) => void,
  extensions?: ExtensionPanel,
) {
  return dispatchEngine(
    q,
    job,
    profile,
    env,
    (candidate, observe, record) =>
      gatewayEngine(
        candidate,
        q.p.tenant,
        env,
        env.HEXYBOT_ACP_RESUME === "true" && candidate.provider === "acp"
          ? agentRecovery(q, job, candidate.profile)
          : undefined,
        record,
        observe,
      ),
    onResponse,
    (status, start, cost) => extensions?.record("model", status, start, cost),
  );
}
