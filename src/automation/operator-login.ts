import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "../connectors/http.ts";
import { object, requireValue as ok } from "../github/rest.ts";
import type { actionsSecrets } from "./actions-secrets.ts";
import type { Policy } from "./policy.ts";

const random = () => randomBytes(32).toString("hex");
const callback = "/operator/callback";
const cookieName = "__Host-hexy";
const cookie = (value: string, seconds: number) =>
  `${cookieName}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}`;

export function githubLogin(
  p: Pick<Policy, "repo" | "repoId" | "installation">,
  origin: string,
  client: string,
  secret: string,
  request: typeof fetch = fetch,
  publisher?: ReturnType<typeof actionsSecrets>,
) {
  const base = new URL(origin);
  ok(
    base.protocol === "https:" &&
      base.origin === origin &&
      /^[\w.-]{3,100}$/.test(client) &&
      secret.length >= 32,
  );
  const redirect = origin + callback;
  const pending = new Map<string, { state: string; verifier: string; expires: number }>();
  const sessions = new Map<string, { token: string; expires: number }>();
  function prune() {
    for (const map of [pending, sessions])
      for (const [key, value] of map) if (value.expires <= Date.now()) map.delete(key);
  }
  function start() {
    prune();
    ok(pending.size < 256);
    const state = random(),
      verifier = random(),
      cookie = random();
    pending.set(cookie, { state, verifier, expires: Date.now() + 300000 });
    const query = new URLSearchParams({
      client_id: client,
      redirect_uri: redirect,
      state,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    return { url: "https://github.com/login/oauth/authorize?" + query, cookie };
  }
  async function verify(id: string) {
    const session = sessions.get(id);
    try {
      ok(session && session.expires > Date.now());
      const signal = AbortSignal.timeout(12000);
      for (let page = 1; page <= 40; page++) {
        const response = await request(
          `https://api.github.com/user/installations/${p.installation}/repositories?per_page=25&page=${page}`,
          {
            redirect: "error",
            signal,
            headers: {
              Authorization: `Bearer ${session.token}`,
              Accept: "application/vnd.github+json",
              "X-GitHub-Api-Version": "2022-11-28",
            },
          },
        );
        ok(response.status === 200);
        const repos = object(await json(response)).repositories;
        ok(Array.isArray(repos));
        const repo = repos.find((r) => r.id === p.repoId);
        if (repo) {
          ok(
            repo.full_name.toLowerCase() === p.repo.toLowerCase() &&
              repo.permissions?.admin === true &&
              sessions.get(id) === session &&
              session.expires > Date.now(),
          );
          return;
        }
        if (repos.length < 25) break;
      }
      throw Error("Access denied.");
    } catch {
      sessions.delete(id);
      throw Error("Repository admin access required.");
    }
  }
  async function finish(browser: string, state: string, code: string) {
    const flow = pending.get(browser);
    ok(flow && flow.expires > Date.now() && flow.state === state && code && code.length <= 512);
    pending.delete(browser);
    const response = await request("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json" },
      body: new URLSearchParams({
        client_id: client,
        client_secret: secret,
        redirect_uri: redirect,
        code_verifier: flow.verifier,
        code,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    ok(response.status === 200);
    const data = object(await json(response));
    prune();
    ok(
      sessions.size < 100 &&
        data.token_type === "bearer" &&
        typeof data.access_token === "string" &&
        data.access_token,
    );
    const id = random();
    sessions.set(id, { token: data.access_token, expires: Date.now() + 1800000 });
    setTimeout(() => sessions.delete(id), 1800000).unref();
    await verify(id);
    return id;
  }
  async function authorize(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", req.url === "/operator" ? "same-origin" : "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    try {
      ok(
        req.headers.host === base.host &&
          req.url &&
          (req.method === "GET" || (req.method === "POST" && req.headers.origin === origin)),
      );
      const id = req.headers.cookie?.match(/(?:^|; *)__Host-hexy=([a-f0-9]{64})(?:;|$)/)?.[1] ?? "";
      const url = new URL(req.url, origin);
      if (req.method === "GET" && req.url === "/operator/login") {
        const flow = start();
        res.writeHead(303, { Location: flow.url, "Set-Cookie": cookie(flow.cookie, 300) }).end();
        return;
      }
      if (req.method === "GET" && url.pathname === callback) {
        const sid = await finish(
          id,
          url.searchParams.get("state") ?? "",
          url.searchParams.get("code") ?? "",
        );
        res.writeHead(303, { Location: "/operator", "Set-Cookie": cookie(sid, 1800) }).end();
        return;
      }
      if (req.method === "POST" && req.url === "/operator/logout") {
        sessions.delete(id);
        res.writeHead(303, { Location: "/operator", "Set-Cookie": cookie("", 0) }).end();
        return;
      }
      if (req.method === "GET" && !sessions.has(id)) {
        res
          .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
          .end(
            '<!doctype html><title>HexyBot · Sign in</title><h1>HexyBot operations</h1><p>Repository administrators only</p><a href="/operator/login">Sign in with GitHub</a>',
          );
        return;
      }
      await verify(id);
      const secrets = publisher && {
        html: publisher.html,
        async save(name: string, value: string, current: () => boolean, destination: string) {
          await verify(id);
          const session = sessions.get(id);
          ok(session);
          return publisher.save(
            session.token,
            name,
            value,
            () => current() && sessions.get(id) === session && session.expires > Date.now(),
            destination,
          );
        },
      };
      return { id, origin, verify: () => verify(id), secrets };
    } catch {
      res
        .writeHead(403, { "Content-Type": "text/html; charset=utf-8" })
        .end(
          'Could not verify repository admin access. <a href="/operator/login">Sign in with GitHub</a>',
        );
      return;
    }
  }
  return { start, verify, finish, authorize };
}
