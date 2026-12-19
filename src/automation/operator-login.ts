import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "../connectors/http.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import type { actionsSecrets } from "./actions-secrets.ts";
import { pagePolicy } from "./admin-ui.ts";
import { signInPage } from "./front-door.ts";
import type { Policy } from "./policy.ts";
import { repoPattern, repositoryInfo, reviewChecks, reviewReport } from "./review-setup.ts";

const random = () => randomBytes(32).toString("hex");
const callback = "/operator/callback";
const cookieName = "__Host-hexy";
const cookie = (value: string, seconds: number) =>
  `${cookieName}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}`;

type Repository = Pick<Policy, "repo" | "repoId" | "installation">;
export function githubLogin(
  p: Repository | undefined,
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
    return { url: `https://github.com/login/oauth/authorize?${query}`, cookie };
  }
  async function* pages(id: string, installation?: number) {
    const session = sessions.get(id);
    ok(session && session.expires > Date.now());
    const signal = AbortSignal.timeout(12000);
    const path = installation
      ? `/user/installations/${installation}/repositories`
      : "/user/installations";
    for (let page = 1; ; page++) {
      const response = await request(`https://api.github.com${path}?per_page=25&page=${page}`, {
        redirect: "error",
        signal,
        headers: {
          Authorization: `Bearer ${session.token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
      ok(response.status === 200);
      const rows = object(await json(response))[installation ? "repositories" : "installations"];
      ok(Array.isArray(rows) && sessions.get(id) === session && session.expires > Date.now());
      yield rows;
      if (rows.length < 25) break;
    }
  }
  function matches(repo: Repository, row: Record<string, unknown>) {
    return (
      row.id === repo.repoId &&
      typeof row.full_name === "string" &&
      row.full_name.toLowerCase() === repo.repo.toLowerCase() &&
      !!row.permissions &&
      object(row.permissions).admin === true
    );
  }
  async function inventory(id: string, repos: Repository[], configured?: Set<number>) {
    const missing: Repository[] = [];
    const byInstallation = new Map<number, Map<number, Repository>>();
    for (const repo of repos) {
      const group = byInstallation.get(repo.installation) ?? new Map<number, Repository>();
      group.set(repo.repoId, repo);
      byInstallation.set(repo.installation, group);
    }
    const allowed: Repository[] = [];
    for await (const installs of pages(id)) {
      for (const install of installs) {
        const group = byInstallation.get(install.id);
        if (!group) continue;
        const candidates: Repository[] = [];
        const before = allowed.length;
        for await (const rows of pages(id, install.id)) {
          for (const row of rows) {
            const repo = group.get(row.id);
            if (repo && matches(repo, row)) allowed.push(repo);
            if (
              configured &&
              !configured.has(row.id) &&
              positiveId(row.id) &&
              row.permissions?.admin === true &&
              typeof row.full_name === "string" &&
              repoPattern.test(row.full_name) &&
              !row.disabled &&
              !row.archived
            ) {
              candidates.push({ repoId: row.id, repo: row.full_name, installation: install.id });
            }
            group.delete(row.id);
          }
          if (!configured && !group.size) break;
        }
        if (allowed.length > before) missing.push(...candidates);
      }
    }
    return { allowed: allowed.sort((a, b) => a.repo.localeCompare(b.repo)), missing };
  }
  async function visible(id: string, repos: Repository[]) {
    return (await inventory(id, repos)).allowed;
  }
  async function verify(id: string, target = p) {
    try {
      ok(target);
      for await (const rows of pages(id, target.installation)) {
        const row = rows.find((r) => r.id === target.repoId);
        if (row) {
          ok(matches(target, row));
          return;
        }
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
    if (p) await verify(id, p);
    return id;
  }
  function sessionId(req: IncomingMessage) {
    return req.headers.cookie?.match(/(?:^|; *)__Host-hexy=([a-f0-9]{64})(?:;|$)/)?.[1] ?? "";
  }
  function entry(req: IncomingMessage) {
    if (req.headers.host !== base.host) return false;
    const session = sessions.get(sessionId(req));
    return session && session.expires > Date.now() ? ("session" as const) : ("github" as const);
  }
  async function authorize(
    req: IncomingMessage,
    res: ServerResponse,
    target = p,
    writer = publisher,
  ) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Referrer-Policy",
      req.url?.startsWith("/operator/r/") ||
        ["/operator", "/operator/checks", "/operator?discover=1"].includes(req.url ?? "")
        ? "same-origin"
        : "no-referrer",
    );
    res.setHeader("Content-Security-Policy", pagePolicy);
    if (req.headers.host !== base.host) {
      res.writeHead(403).end();
      return;
    }
    try {
      ok(
        req.url &&
          (req.method === "GET" || (req.method === "POST" && req.headers.origin === origin)),
      );
      const id = sessionId(req);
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
      if (req.method === "GET" && entry(req) !== "session") {
        res
          .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
          .end(signInPage(base.host));
        return;
      }
      if (target) await verify(id, target);
      else ok(req.method === "GET" && sessions.has(id));
      const secrets = target &&
        writer && {
          html: writer.html,
          async save(name: string, value: string, current: () => boolean, destination: string) {
            await verify(id, target);
            const session = sessions.get(id);
            ok(session);
            return writer.save(
              session.token,
              name,
              value,
              () => current() && sessions.get(id) === session && session.expires > Date.now(),
              destination,
            );
          },
        };
      async function inspect() {
        const session = sessions.get(id);
        ok(session && target && session.expires > Date.now());
        const signal = AbortSignal.timeout(20000);
        const read = async (path: string) => {
          ok(sessions.get(id) === session && session.expires > Date.now());
          const response = await request(`https://api.github.com/${path}`, {
            redirect: "error",
            signal,
            headers: {
              Authorization: `Bearer ${session.token}`,
              Accept: "application/vnd.github+json",
              "X-GitHub-Api-Version": "2022-11-28",
            },
          });
          if (response.status !== 200) {
            await response.body?.cancel();
            throw Error();
          }
          return json(response);
        };
        const repo = repositoryInfo(await read(`repos/${target.repo}`));
        ok(repo.repoId === target.repoId && repo.repo.toLowerCase() === target.repo.toLowerCase());
        const checks = await reviewChecks(repo, read);
        await verify(id, target);
        return reviewReport(repo, checks);
      }
      return { id, origin, verify: () => verify(id, target), secrets, inspect };
    } catch {
      res
        .writeHead(403, { "Content-Type": "text/html; charset=utf-8" })
        .end(
          signInPage(
            base.host,
            "Could not verify repository admin access. Check your account and sign in again.",
          ),
        );
      return;
    }
  }
  return { start, verify, finish, authorize, visible, inventory, entry };
}
