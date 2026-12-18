import { createHmac, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { account, codex, deviceLogin, type vault } from "../codex.ts";
import { requireValue as ok } from "../github/rest.ts";
import { authenticated } from "./dashboard.ts";

type Entry = {
  name: string;
  model: string;
  status: () => Promise<string | undefined>;
  connect: (
    show: (code: string) => void,
    signal: AbortSignal,
    current: () => boolean,
  ) => Promise<void>;
  test: (signal: AbortSignal) => Promise<void>;
};

export function codexEntry(
  name: string,
  model: string,
  scope: ReturnType<typeof vault> | undefined,
  reserve: () => void,
): Entry {
  return {
    name,
    model,
    status: () =>
      account("status", scope)
        .then((value) => value || "Missing login")
        .catch(() => "Missing or unreadable login"),
    connect: (show, signal, current) => deviceLogin(scope, show, signal, current),
    async test(signal) {
      const engine = codex(model, [scope]);
      reserve();
      const answer = await engine(
        "Return only the requested text.",
        "Reply with exactly HEXYBOT_OK",
        signal,
      );
      if (answer.trim() !== "HEXYBOT_OK") throw Error("Unexpected response.");
    },
  };
}

const path = "/operator/codex";
const random = () => randomBytes(32).toString("hex");
type State = { owner: string; message: string; code?: string; controller?: AbortController };
export function codexPanel(
  password: string,
  entries: Entry[],
  current: () => boolean,
  local = false,
) {
  const states = new Map<string, State>();
  const key = random();
  const tokenFor = (owner: string, bucket = Math.floor(Date.now() / 300000)) =>
    createHmac("sha256", key).update(`${owner}:${bucket}`).digest("hex");
  let closed = false;
  function start(entry: Entry, owner: string, action: string) {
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
          await entry.connect(
            (code) => {
              ok(valid() && /^[A-Z0-9-]{4,32}$/.test(code));
              state.code = code;
              state.message = "Waiting for OpenAI approval";
            },
            controller.signal,
            valid,
          );
          state.message = "Sign-in complete";
        } else {
          await entry.test(controller.signal);
          state.message = "Test passed · Codex replied as expected";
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
        delete state.controller;
      }
    })();
  }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    try {
      const host = `127.0.0.1:${req.socket.localPort}`;
      ok(!closed && req.url === path && req.headers.host === host && current());
      if (!authenticated(password, req.headers.authorization)) {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="HexyBot"' }).end();
        return;
      }
      const cookie = req.headers.cookie?.match(/(?:^|; *)hexy_codex=([a-f0-9]{64})(?:;|$)/)?.[1];
      const owner = cookie ?? random();
      if (req.method === "POST") {
        ok(
          cookie &&
            req.headers.origin === `http://${host}` &&
            req.headers["content-type"]?.split(";")[0] === "application/x-www-form-urlencoded",
        );
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          ok(body.length <= 1024);
        }
        const form = new URLSearchParams(body);
        const token = form.get("token");
        ok(
          current() &&
            (token === tokenFor(owner) ||
              token === tokenFor(owner, Math.floor(Date.now() / 300000) - 1)),
        );
        const entry = entries.find((e) => e.name === form.get("name"));
        ok(entry);
        const action = form.get("action");
        if (action === "cancel") {
          const state = states.get(entry.name);
          ok(state?.owner === owner && state.controller);
          state.controller.abort();
          delete state.code;
        } else {
          ok(action);
          if (action === "test") ok((await entry.status()) === "connected" && current());
          start(entry, owner, action);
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
            /^[a-z][a-z0-9-]{0,30}$/.test(entry.name) &&
              /^[\w~][\w./:~-]{0,127}$/.test(entry.model),
          );
          const state = states.get(entry.name);
          const busy = !!state?.controller;
          const mine = state?.owner === owner;
          const status = busy ? "In progress" : await entry.status();
          const code = mine ? state?.code : undefined;
          const button = (action: string, title: string) =>
            `<button name="action" value="${action}">${title}</button>`;
          return `<article><h2>${entry.name}</h2><small>${entry.model} · ${status}</small>
    ${mine ? `<p role="status">${state.message}</p>` : ""}
    ${code ? `<p>Enter this code at <a href="https://auth.openai.com/codex/device" target="_blank" rel="noopener noreferrer">OpenAI device sign-in ↗</a></p><strong>${code}</strong><p>Keep this page open. The code expires in at most ten minutes.</p>` : ""}
    <form method="post" action="${path}"><input type="hidden" name="token" value="${tokenFor(owner)}"><input type="hidden" name="name" value="${entry.name}">
    ${busy ? (mine ? button("cancel", "Cancel") : "") : button("connect", status === "connected" ? "Reconnect Codex" : "Connect Codex") + (status === "connected" ? button("test", "Test connection · 1 call") : "")}</form></article>`;
        }),
      );
      ok(!closed && current());
      const refresh = [...states.values()].some((s) => s.controller && s.owner === owner);
      res
        .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${refresh ? '<meta http-equiv="refresh" content="3">' : ""}
   <title>Codex accounts · HexyBot</title><style>body{font:16px/1.55 system-ui;background:#f7f7f5;color:#19293c;max-width:42rem;margin:7vh auto;padding:1rem}article{background:white;border:1px solid #d8deda;border-radius:14px;padding:1.5rem;margin:1rem 0}h2{margin:0}small{color:#52647a}button{background:#155244;color:white;border:0;border-radius:8px;padding:.8rem 1rem;font:inherit;cursor:pointer;margin:1rem .6rem 0 0}strong{font:700 2rem monospace;letter-spacing:.12em}a{color:#155244}</style>
   <small>HexyBot / ${local ? "Local operator" : '<a href="/operator">Operations</a>'}</small><h1>Codex accounts</h1>
   <p>${local ? "This Mac uses the local CLI login. The credential is saved in a private plaintext file under ~/.hexybot." : "Each login is encrypted for this installation."} Reconnecting replaces the saved login after approval.</p>
   ${cards.join("")}<small>Testing sends a fixed synthetic prompt and uses plan quota. No repository data is sent. Refresh before submitting an expired form.</small></html>`);
    } catch {
      res.writeHead(403).end("Request denied. Refresh the page and try again.");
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
