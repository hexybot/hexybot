import { json, redact, secret, send } from "../connectors/http.ts";
import { digest } from "../core.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import type { Policy } from "./policy.ts";

type Grant = { access: string; until: number };
const cache = new WeakMap<Policy, { identity: string; grant: Promise<Grant> }>();
export async function designNode(
  p: Policy,
  file: string,
  node: string,
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
) {
  const client = secret(env, "HEXYBOT_FIGMA_CLIENT_ID");
  const key = secret(env, "HEXYBOT_FIGMA_CLIENT_SECRET");
  const refresh = secret(env, "HEXYBOT_FIGMA_REFRESH_TOKEN");
  const identity = digest([client, key, refresh]);
  const basic = Buffer.from(`${client}:${key}`).toString("base64");
  async function renew() {
    const response = await send(request, "https://api.figma.com/v1/oauth/refresh", {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ refresh_token: refresh }),
    });
    const { access_token: access, expires_in: seconds } = object(await json(response));
    ok(typeof access === "string" && /^[!-~]{1,4096}$/.test(access) && positiveId(seconds));
    return { access, until: Date.now() + Math.min(seconds, 3600) * 1000 };
  }
  let entry = cache.get(p);
  if (entry?.identity === identity) {
    const current = await entry.grant;
    if (current.until <= Date.now() + 30000 && cache.get(p) === entry) cache.delete(p);
  }
  entry = cache.get(p);
  if (!entry || entry.identity !== identity) {
    entry = { identity, grant: renew() };
    cache.set(p, entry);
  }
  try {
    const { access } = await entry.grant;
    const url = new URL(`https://api.figma.com/v1/files/${file}/nodes`);
    url.searchParams.set("ids", node);
    url.searchParams.set("depth", "1");
    const data = object(
      await json(await send(request, url, { headers: { Authorization: `Bearer ${access}` } })),
    );
    const doc = object(object(object(data.nodes)[node]).document);
    ok(doc.id === node);
    const summary = (value: unknown) => {
      const { name, type, absoluteBoundingBox: box } = object(value);
      ok(typeof name === "string" && typeof type === "string");
      const { width, height } = object(box ?? {});
      return {
        name: redact(name, [access, key, refresh, basic]).slice(0, 80),
        type: redact(type, [access, key, refresh, basic]).slice(0, 30),
        width: typeof width === "number" ? width : undefined,
        height: typeof height === "number" ? height : undefined,
      };
    };
    return {
      ...summary(doc),
      children: Array.isArray(doc.children) ? doc.children.slice(0, 8).map(summary) : [],
    };
  } catch {
    if (cache.get(p) === entry) cache.delete(p);
    throw new Error("Figma read failed");
  }
}
