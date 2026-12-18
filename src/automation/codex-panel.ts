import { createHmac, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  account,
  codex,
  deviceLogin,
  localLogin,
  subscriptionModels,
  type vault,
} from "../codex.ts";
import { requireValue as ok } from "../github/rest.ts";
import { defaults, type Engine } from "../review.ts";
import { adminNav, adminStyle } from "./admin-ui.ts";
import { authenticated } from "./dashboard.ts";
import { proxyPanel } from "./proxy-panel.ts";
import { type Subscription, subscriptions } from "./subscriptions.ts";

type Entry = {
  name: string;
  kind?: Subscription;
  agent?: "acp" | "claude-code";
  label?: string;
  models?: string[];
  model: string;
  status: () => Promise<string | undefined>;
  connect?: (
    show: (code: string, url?: string) => void,
    signal: AbortSignal,
    current: () => boolean,
    manual: (signal: AbortSignal) => Promise<string>,
    verify?: () => Promise<void>,
  ) => Promise<void>;
  disconnect?: (current: () => boolean) => Promise<void>;
  test: (signal: AbortSignal, model: string) => Promise<void>;
};

export function localSubscriptions(reserve: () => void) {
  return (Object.keys(subscriptions) as Subscription[]).map((kind) => {
    const models = subscriptionModels(kind);
    const model = kind === "codex" ? defaults.codex : models[0];
    ok(model);
    return codexEntry(
      kind.replace("oauth/", ""),
      model,
      localLogin(kind),
      reserve,
      models,
      "Local login",
    );
  });
}

export function agentEntry(
  name: string,
  agent: "acp" | "claude-code",
  model: string,
  reserve: () => void,
  engine: Engine,
): Entry {
  return {
    name,
    agent,
    model,
    status: async () => "Agent-managed",
    test: (signal) => testConnection(engine, reserve, signal),
  };
}

async function testConnection(engine: Engine, reserve: () => void, signal: AbortSignal) {
  reserve();
  const answer = await engine(
    "Return only the requested text.",
    "Reply with exactly HEXYBOT_OK",
    signal,
  );
  if (answer.trim() !== "HEXYBOT_OK") throw Error("Unexpected response.");
}

export function codexEntry(
  name: string,
  model: string,
  scope: ReturnType<typeof vault> | undefined,
  reserve: () => void,
  models = [model],
  label = name,
  env: NodeJS.ProcessEnv = process.env,
): Entry {
  return {
    name,
    kind: scope?.kind ?? "codex",
    models,
    label,
    model,
    status: () =>
      account("status", scope)
        .then((value) => value || "Missing login")
        .catch((error) => (error?.code === "ENOENT" ? "Not connected" : "Login unavailable")),
    async disconnect(current) {
      await account("logout", scope, current);
    },
    connect: (show, signal, current, manual, verify) =>
      deviceLogin(scope, show, signal, current, manual, verify, env),
    async test(signal, selected) {
      const engine = codex(selected, [scope], undefined, undefined, env);
      await testConnection(engine, reserve, signal);
    },
  };
}

const htmlText = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const random = () => randomBytes(32).toString("hex");
type State = {
  owner: string;
  message: string;
  code?: string;
  url?: string;
  submit?: (value: string) => void;
  controller?: AbortController;
};
export function codexPanel(
  password: string,
  entries: Entry[],
  current: () => boolean,
  local = false,
  proxies: ReturnType<typeof proxyPanel> | undefined = local
    ? proxyPanel(Object.keys(subscriptions), process.env)
    : undefined,
  root = "/operator",
  repo = "",
) {
  const path = `${root}/codex`;
  const states = new Map<string, State>();
  const key = random();
  const tokenFor = (owner: string, bucket = Math.floor(Date.now() / 300000)) =>
    createHmac("sha256", key).update(`${owner}:${bucket}`).digest("hex");
  let closed = false;
  function start(
    entry: Entry,
    owner: string,
    action: string,
    model: string,
    verify?: () => Promise<void>,
  ) {
    ok(!states.get(entry.name)?.controller && (action === "connect" || action === "test"));
    const controller = new AbortController();
    const state: State = {
      owner,
      controller,
      message: action === "test" ? "Testing…" : "Starting sign-in…",
    };
    states.set(entry.name, state);
    const timer = setTimeout(() => controller.abort(), action === "test" ? 90000 : 600000);
    timer.unref();
    const valid = () => !closed && !controller.signal.aborted && current();
    void (async () => {
      try {
        if (action === "connect") {
          ok(entry.connect);
          await entry.connect(
            (code, url) => {
              ok(
                valid() &&
                  ((!code && entry.kind === "oauth/openai") || /^[a-zA-Z0-9-]{4,32}$/.test(code)),
              );
              state.url = url ?? "https://auth.openai.com/codex/device";
              state.code = code;
              state.message = "Waiting for approval";
            },
            controller.signal,
            valid,
            (signal) =>
              new Promise<string>((resolve, reject) => {
                ok(valid() && !signal.aborted && entry.kind === "oauth/openai");
                state.submit = resolve;
                signal.addEventListener("abort", () => reject(Error("Cancelled")), { once: true });
              }),
            verify,
          );
          state.message = "Sign-in complete";
        } else {
          await entry.test(controller.signal, model);
          state.message = `Test passed · ${htmlText(model)} replied as expected`;
        }
      } catch {
        state.message = controller.signal.aborted
          ? "Cancelled or expired. Try again."
          : action === "test"
            ? "Test failed. Check access, model, quota and budget."
            : "Sign-in failed. Check device access and retry.";
      } finally {
        clearTimeout(timer);
        delete state.code;
        delete state.url;
        delete state.submit;
        delete state.controller;
      }
    })();
  }
  async function handle(
    req: IncomingMessage,
    res: ServerResponse,
    session?: {
      origin: string;
      id: string;
      verify: () => Promise<void>;
      secrets?: {
        html: (token: string) => string;
        save: (
          name: string,
          value: string,
          current: () => boolean,
          destination: string,
        ) => Promise<string>;
      };
    },
  ) {
    const nonce = random();
    res.setHeader("Cache-Control", "no-store");
    // A no-referrer form can send Origin: null, even to this same server.
    res.setHeader("Referrer-Policy", "same-origin");
    let reason = "This request is no longer valid.";
    res.setHeader(
      "Content-Security-Policy",
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
    );
    try {
      const host = session ? new URL(session.origin).host : `127.0.0.1:${req.socket.localPort}`;
      reason = "Open the exact panel URL printed at startup.";
      ok(!closed && req.url === path && req.headers.host === host && current());
      if (!session && !authenticated(password, req.headers.authorization)) {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="HexyBot"' }).end();
        return;
      }
      const cookie =
        session?.id ?? req.headers.cookie?.match(/(?:^|; *)hexy_codex=([a-f0-9]{64})(?:;|$)/)?.[1];
      const owner = cookie ?? random();
      if (req.method === "POST") {
        reason = "Use the same browser tab and allow cookies for this site.";
        ok(
          cookie &&
            req.headers.origin === (session?.origin ?? `http://${host}`) &&
            req.headers["content-type"]?.split(";")[0] === "application/x-www-form-urlencoded",
        );
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          ok(body.length <= 8192);
        }
        const form = new URLSearchParams(body);
        const token = form.get("token");
        reason = "This form has expired. Open the panel again to get a fresh form.";
        ok(
          current() &&
            (token === tokenFor(owner) ||
              token === tokenFor(owner, Math.floor(Date.now() / 300000) - 1)),
        );
        reason = "The account or action is no longer available. Check the current status.";
        const action = form.get("action");
        if (action === "publish-secret") {
          reason =
            "Could not confirm the GitHub save. Check the value, organization ownership, existing repository access, App permissions and GitHub Actions settings before retrying.";
          ok(session?.secrets);
          const result = await session.secrets.save(
            form.get("name") ?? "",
            form.get("value") ?? "",
            () => !closed && current(),
            form.get("destination") ?? "",
          );
          res
            .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
            .end(
              `<!doctype html><title>GitHub Actions · HexyBot</title><p>${result}</p><a href="${path}">Return to model connections</a>`,
            );
          return;
        }
        if (action === "save-proxy" || action === "clear-proxy") {
          reason =
            "Check proxy access and enter an HTTP or HTTPS proxy URL. Reopen the panel to try again.";
          ok(proxies);
          await session?.verify();
          ok(current() && !closed);
          proxies.save(form.get("name") ?? "", form, action === "clear-proxy");
          res.writeHead(303, { Location: `${path}#proxies` }).end();
          return;
        }
        const entry = entries.find((e) => e.name === form.get("name"));
        ok(entry);
        if (action === "disconnect") {
          ok(!states.get(entry.name)?.controller && entry.disconnect);
          await entry.disconnect(() => !closed && current());
          states.delete(entry.name);
        } else if (action === "callback") {
          const state = states.get(entry.name);
          const callback = form.get("callback");
          ok(
            state?.owner === owner && state.submit && callback && !state.controller?.signal.aborted,
          );
          state.submit(callback);
          delete state.submit;
        } else if (action === "cancel") {
          const state = states.get(entry.name);
          ok(state?.owner === owner && state.controller);
          state.controller.abort();
          delete state.code;
          delete state.url;
          delete state.submit;
        } else {
          ok(action);
          if (action === "test")
            ok((entry.agent || (await entry.status()) === "connected") && current());
          if (entry.agent) ok(action === "test");
          const model = form.get("model") ?? entry.model;
          ok((entry.models ?? [entry.model]).includes(model));
          start(entry, owner, action, model, session?.verify);
        }
        res.writeHead(303, { Location: path }).end();
        return;
      }
      ok(req.method === "GET");
      if (!cookie)
        res.setHeader("Set-Cookie", `hexy_codex=${owner}; HttpOnly; SameSite=Strict; Path=${path}`);
      const cards = await Promise.all(
        entries.map(async (entry) => {
          ok(
            /^[a-z][a-z0-9:-]{0,60}$/.test(entry.name) &&
              /^[\w~][\w./:~-]{0,127}$/.test(entry.model),
          );
          const state = states.get(entry.name);
          const busy = !!state?.controller;
          const mine = state?.owner === owner;
          const status = busy ? "In progress" : await entry.status();
          const code = mine ? state?.code : undefined;
          const button = (action: string, title: string) =>
            `<button name="action" value="${action}">${title}</button>`;
          const { title, hint } =
            entry.agent === "claude-code"
              ? {
                  title: "Claude Code",
                  hint: 'Sign in on the host with <code>claude auth login --claudeai</code> in the isolated client environment. <a href="https://code.claude.com/docs/en/authentication">Setup ↗</a>',
                }
              : entry.agent
                ? {
                    title: "ACP agent",
                    hint: "Sign in with the configured agent on the host. See Agent sign-in below.",
                  }
                : subscriptions[entry.kind ?? "codex"];
          const connected = status === "connected";
          const url = mine && state?.url;
          const models = entry.models ?? [entry.model];
          const choose =
            models.length > 1
              ? `<label>Test model <select name="model">${models.map((m) => `<option${m === entry.model ? " selected" : ""}>${htmlText(m)}</option>`).join("")}</select></label>`
              : `<p>Model · ${htmlText(entry.model)}</p>`;
          return `<article><small>${htmlText(entry.label ?? entry.name)}</small><h2>${title}</h2><span class="${connected ? "ready" : ""}">${htmlText(status ?? "Unknown")}</span>
          <p>${hint}</p>
          ${mine ? `<p role="status">${state.message}</p>` : ""}
          ${url ? `<p><a ${code ? "data-copy" : ""} href="${htmlText(url)}" target="_blank" rel="noopener noreferrer">Open ${title} sign-in ↗</a></p>${code ? `<strong style="user-select:all">${code}</strong><p role="status" data-copy-status>Enter this code on the provider page. Keep this tab open.</p>` : ""}` : ""}
          <form method="post" action="${path}"><input type="hidden" name="token" value="${tokenFor(owner)}"><input type="hidden" name="name" value="${entry.name}">
          ${mine && state.submit ? `<label>After approval, <a href="${path}">refresh to check</a>. If the redirect failed, paste the full localhost callback URL here.<input name="callback" type="password" autocomplete="off"></label>${button("callback", "Finish sign-in")}` : ""}
          ${busy ? (mine ? button("cancel", "Cancel") : "Another administrator is signing in.") : entry.agent ? choose + button("test", "Test connection · 1 call") : (connected ? choose + button("test", "Test connection · 1 call") : `<small>Default model · ${htmlText(entry.model)}</small><br>`) + button("connect", connected ? `Reconnect ${title}` : `Connect ${title}`)}
          ${!busy && (connected || status === "reauthentication required") ? `<details><summary>Disconnect</summary>Remove this login for all listed profiles? This leaves provider access intact. ${button("disconnect", "Remove saved login")}</details>` : ""}
          </form></article>`;
        }),
      );
      ok(!closed && current());
      const active = [...states.values()].filter((s) => s.controller && s.owner === owner);
      const refresh = active.length && !active.some((s) => s.submit);
      res
        .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${refresh ? '<meta http-equiv="refresh" content="3">' : ""}
   <title>Model connections · HexyBot</title><style>
   ${adminStyle}
   main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,26rem),1fr));gap:1rem}article,details{background:white;border:1px solid #d4deda;border-radius:14px;padding:1.4rem;overflow-wrap:anywhere}article{display:flex;flex-direction:column;align-items:start}form{width:100%;margin-top:auto}h2{margin:.25rem 0}small,label{color:#52647a}span{background:#ecf0f4;border-radius:1rem;padding:.2rem .7rem;font-size:.88rem}.ready{background:#d6f4e2;color:#12563e}button,select,input{border-radius:8px;padding:.7rem;font:inherit}button{background:#155244;color:white;border:0;cursor:pointer;margin:.8rem .5rem 0 0}button:hover{background:#0a3c32}button+button{background:#ebf2ef;color:#155244}select,input{width:100%;box-sizing:border-box;border:1px solid #9fb4ad;background:white;color:inherit}strong{font:700 1.6rem monospace;letter-spacing:.1em}a{color:#155244}details{margin-top:1rem}summary{cursor:pointer;font-weight:600}details a{display:inline-block;margin:.5rem 1rem .5rem 0}
   </style>
   ${adminNav(local, true, true, root)}
   <span class="tag">${local ? "Local session" : repo ? htmlText(repo) : "App gateway"}</span><h1>Model connections</h1>
   ${session?.secrets?.html(tokenFor(owner)) ?? ""}
   <p>${local ? "Local logins persist in private plaintext files under ~/.hexybot. Only Codex shares its login with the CLI." : "Each login is encrypted for this installation."} Reconnecting replaces the saved login after approval.</p>
   <p>Each test sends one synthetic prompt and uses quota. No repository data is sent. Model access depends on your plan. Tests leave task routing unchanged.</p>
   <main>${cards.join("") || "<article>To enable subscription sign-in, configure a subscription route, credential names and HEXYBOT_CODEX_SECRET on the gateway.</article>"}</main>
   <section id="proxies">${proxies?.html(tokenFor(owner)) ?? ""}</section>
   <details><summary>API keys and coding plans</summary><p>Store keys in your gateway secret manager. Choose a provider to open its setup page.</p>
   <a href="https://commandcode.ai/docs/studio">Command Code ↗</a><a href="https://z.ai/manage-apikey/apikey-list">GLM Coding ↗</a><a href="https://opencode.ai/console">OpenCode Go ↗</a><a href="https://api-docs.deepseek.com/">DeepSeek ↗</a><a href="https://platform.minimax.io/user-center/basic-information/interface-key">MiniMax Coding ↗</a><a href="https://platform.openai.com/api-keys">OpenAI API ↗</a><a href="https://platform.claude.com/settings/keys">Claude API ↗</a></details>
   <details><summary>Agent sign-in · Claude Code and ACP</summary><p>Sign in on the gateway host using the agent’s own setup. Configure its pinned executable and model in the policy.</p>
   <a href="https://code.claude.com/docs/en/authentication">Claude Code ↗</a><a href="https://antigravity.google/docs/cli/acp/">Gemini via Antigravity ↗</a><a href="https://meta-models.github.io/muse-code-sdk/next/guides/editors-acp/">Muse ACP ↗</a></details>
   <script nonce="${nonce}">
   if (navigator.clipboard?.writeText) {
     for (const link of document.querySelectorAll("a[data-copy]")) {
       const card = link.closest("article");
       const status = card.querySelector("[data-copy-status]");
       link.textContent = link.textContent.replace("Open ", "Copy code and open ");
       link.addEventListener("click", async event => {
         if (!event.isTrusted) return;
         try {
           await navigator.clipboard.writeText(card.querySelector("strong").textContent);
           status.textContent = "Code copied. Paste it on the provider page.";
         } catch {
           status.textContent = "Clipboard unavailable. Select the code above and copy it manually.";
         }
       });
     }
   }
   </script></html>`);
    } catch {
      res
        .writeHead(403, { "Content-Type": "text/html; charset=utf-8" })
        .end(
          `<!doctype html><title>HexyBot · Model connections</title><p>${reason}</p><a href="${path}">Return to model connections</a>`,
        );
    }
  }
  return {
    handle,
    close() {
      closed = true;
      for (const state of states.values()) state.controller?.abort();
      states.clear();
    },
  };
}
