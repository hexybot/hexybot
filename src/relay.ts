import { createHmac, timingSafeEqual } from "node:crypto";
import { AppInstallationAccessError, mintAppToken, revokeAppToken } from "./github/app.ts";
import { object, requireValue as ok, positiveId, sameName } from "./github/rest.ts";

type Env = Partial<
  Record<
    "HEXYBOT_ROUTES" | "HEXYBOT_APP_ID" | "HEXYBOT_PRIVATE_KEY" | "HEXYBOT_WEBHOOK_SECRET",
    string
  >
>;
export function routes(env: Env) {
  const entries: unknown = JSON.parse(env.HEXYBOT_ROUTES ?? "");
  ok(Array.isArray(entries) && entries.length > 0);
  const seen = new Set<number>();
  return entries.map((value) => {
    const { installation, repoId, repo, ref } = object(value);
    ok(
      positiveId(installation) &&
        positiveId(repoId) &&
        !seen.has(repoId) &&
        typeof repo === "string" &&
        /^[\w-]+\/[\w-][\w.-]*$/.test(repo) &&
        !repo.includes("..") &&
        typeof ref === "string" &&
        /^[\w-]+(?:[./][\w-]+)*$/.test(ref),
    );
    seen.add(repoId);
    return { installation, repoId, repo, ref };
  });
}
const reply = (status: number) => new Response(null, { status });
export async function relay(
  req: Request,
  env: Env,
  transport: typeof fetch = fetch,
  mint: typeof mintAppToken = mintAppToken,
) {
  if (req.method !== "POST" || new URL(req.url).pathname !== "/github") return reply(404);
  const secret = env.HEXYBOT_WEBHOOK_SECRET,
    app = Number(env.HEXYBOT_APP_ID),
    pem = env.HEXYBOT_PRIVATE_KEY;
  if (!secret || secret.length < 32 || !positiveId(app) || !pem) return reply(503);
  const signature = req.headers.get("x-hub-signature-256") ?? "";
  if (!/^sha256=[0-9a-f]{64}$/.test(signature) || !req.body) return reply(401);
  let data: Record<string, unknown>;
  try {
    const reader = req.body.getReader(),
      chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 1048576) {
        await reader.cancel();
        return reply(413);
      }
      chunks.push(value);
    }
    const raw = Buffer.concat(chunks);
    if (
      !timingSafeEqual(
        Buffer.from(signature.slice(7), "hex"),
        createHmac("sha256", secret).update(raw).digest(),
      )
    )
      return reply(401);
    data = object(JSON.parse(raw.toString("utf8")));
  } catch {
    return reply(400);
  }
  const event = req.headers.get("x-github-event");
  // Deliveries only accelerate reconciliation. Never relay an actor, ref, command or issue body.
  if (
    !(event === "pull_request" && data.action === "closed" && data.pull_request) &&
    !(event === "issues" && data.action === "unassigned" && data.issue)
  )
    return reply(204);
  try {
    const repo = object(data.repository),
      installation = object(data.installation);
    const target = routes(env).find(
      (r) =>
        r.installation === installation.id &&
        r.repoId === repo.id &&
        sameName(repo.full_name, r.repo),
    );
    if (!target) return reply(204);
    const request: typeof fetch = (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set("user-agent", "HexyBot-Relay");
      return transport(url, { ...init, headers });
    };
    const token = await mint(
      app,
      target.installation,
      target.repoId,
      pem,
      { actions: "write" },
      request,
    );
    try {
      const response = await request(
        `https://api.github.com/repos/${target.repo}/actions/workflows/hexybot-watch.yml/dispatches`,
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(8000),
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "X-GitHub-Api-Version": "2022-11-28",
          },
          body: JSON.stringify({ ref: target.ref }),
        },
      );
      await response.body?.cancel();
      return reply(response.ok ? 202 : 502);
    } finally {
      await revokeAppToken(token, request).catch(() => {});
    }
  } catch (error) {
    if (error instanceof AppInstallationAccessError)
      return new Response(error.message, { status: 502 });
    return reply(502);
  }
}
export default { fetch: (req: Request, env: Env) => relay(req, env) };
