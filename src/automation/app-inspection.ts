import { json, send } from "../connectors/http.ts";
import { appJwt } from "../github/app.ts";
import { object, requireValue as ok } from "../github/rest.ts";
import { subscriptions } from "./github-events.ts";
import type { Policy } from "./policy.ts";

function names(value: unknown) {
  ok(Array.isArray(value) && value.every((x) => typeof x === "string" && /^[a-z0-9_]+$/.test(x)));
  return value.sort() as string[];
}
function permissions(value: unknown) {
  const entries = Object.entries(object(value));
  ok(
    entries.every(
      ([k, v]) => /^[a-z0-9_]+$/.test(k) && (v === "read" || v === "write" || v === "admin"),
    ),
  );
  return Object.fromEntries(entries);
}
export async function inspectApp(p: Policy, env: NodeJS.ProcessEnv, request: typeof fetch = fetch) {
  const appId = Number(env.HEXYBOT_APP_ID);
  const jwt = appJwt(appId, env.HEXYBOT_PRIVATE_KEY ?? "");
  const get = async (path: string) =>
    object(
      await json(
        await send(request, "https://api.github.com" + path, {
          headers: {
            Authorization: "Bearer " + jwt,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
          },
        }),
      ),
    );
  const app = await get("/app");
  ok(app.id === appId && (env.HEXYBOT_APP_SLUG === undefined || app.slug === env.HEXYBOT_APP_SLUG));
  const installation = await get(`/repos/${p.repo}/installation`);
  ok(installation.app_id === appId && installation.id === p.installation);
  const hook = await get("/app/hook/config");
  const events = names(app.events);
  const requested = permissions(app.permissions);
  const granted = permissions(installation.permissions);
  const rank = (v: unknown) => (v === "admin" ? 3 : v === "write" ? 2 : v === "read" ? 1 : 0);
  const missing = (required: Record<string, unknown>) =>
    Object.keys(required)
      .filter((k) => rank(granted[k]) < rank(required[k]))
      .sort();
  const gateway = {
    metadata: "read",
    issues: "write",
    contents: p.mode === "triage" ? "read" : "write",
    ...(p.mode !== "triage" || p.conversation?.inline
      ? { pull_requests: "write" }
      : p.conversation
        ? { pull_requests: "read" }
        : {}),
  };
  return {
    appId,
    installation: p.installation,
    repositoryIdVerified: false,
    suspended: installation.suspended_at !== null,
    requested,
    granted,
    requestedBeyondGrant: missing(requested),
    missingGatewayPermissions: missing(gateway),
    events,
    installationEvents: names(installation.events),
    missingEvents: Object.keys(subscriptions).filter((e) => !events.includes(e)),
    extraEvents: events.filter((e) => !Object.hasOwn(subscriptions, e)),
    eventsMissingReadAccess: Object.entries(subscriptions)
      .filter(([, permission]) => permission && !rank(granted[permission]))
      .map(([e]) => e),
    webhook: {
      https: typeof hook.url === "string" && URL.parse(hook.url)?.protocol === "https:",
      json: hook.content_type === "json",
      verifyTLS: hook.insecure_ssl === "0" || hook.insecure_ssl === 0,
    },
  };
}
