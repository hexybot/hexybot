import { appPattern } from "./app-identity.ts";
import { object, requireValue as ok } from "./github/rest.ts";
import { type Route, route } from "./review.ts";

export type Profile = Route & {
  card?: import("./decision.ts").Card;
  subscription?: "codex";
  profile: string;
  secret: string;
};
export function catalog(base: Route, entries: unknown = {}) {
  const profiles = new Map<string, Profile>();
  const providers = new Map<string, string>();
  function add(profile: string, config: Route, secret: string) {
    ok(/^[a-z][a-z0-9-]{0,30}$/.test(profile) && !profiles.has(profile));
    ok(/^HEXYBOT_MODEL_KEY(?:_[A-Z][A-Z0-9_]{0,39})?$/.test(secret));
    ok(!providers.has(secret) || providers.get(secret) === config.provider);
    providers.set(secret, config.provider);
    profiles.set(profile, { ...config, profile, secret });
  }
  add("default", base, "HEXYBOT_MODEL_KEY");
  const records = Object.entries(object(entries));
  ok(records.length <= 16);
  for (const [name, input] of records) {
    const data = object(input);
    const { provider, model, secret } = data;
    ok(
      Object.keys(data).length === 3 &&
        typeof provider === "string" &&
        typeof model === "string" &&
        model.length &&
        typeof secret === "string",
    );
    add(name, route(provider, model), secret);
  }
  return profiles;
}
export function select<T extends object>(profiles: Map<string, T>, name: unknown = "default") {
  ok(typeof name === "string");
  const entry = profiles.get(name);
  ok(entry);
  return entry;
}
export function isHandle(body: unknown) {
  return typeof body === "string" && appPattern(/^[/@]hexy?bot handle$/).test(body);
}
export function reviewName(body: unknown) {
  ok(typeof body === "string");
  if (isHandle(body)) return "default";
  const match = appPattern(/^[/@]hexy?bot review(?: ([a-z][a-z0-9-]{0,30}))?$/).exec(body);
  ok(match && match[0] === body);
  return match[1] ?? "default";
}
export function selectReview(body: unknown, profiles: Map<string, Profile>) {
  return select(profiles, reviewName(body));
}
