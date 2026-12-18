import { object, requireValue as ok } from "../github/rest.ts";
import type { Profile } from "../profiles.ts";
import { defaults, route } from "../review.ts";
import { isSubscription, type Subscription } from "./subscriptions.ts";

export function credentialNames(value: unknown): string[] {
  ok(
    Array.isArray(value) &&
      value.length &&
      new Set(value).size === value.length &&
      value.every((n) => typeof n === "string" && /^[a-z][a-z0-9-]{0,30}$/.test(n)),
  );
  return value;
}
export const tasks = ["ci", "dependencies", "upstream-port", "fix", "implement"] as const;
export type Task = (typeof tasks)[number];
export function isTask(value: unknown): value is Task {
  return tasks.some((task) => task === value);
}
export type GatewayProfile =
  | (Profile & { backupModel?: string; credentials?: never; secrets?: string[] })
  | {
      provider: Subscription;
      model: string;
      profile: string;
      credentials: string[];
      secret?: never;
    }
  | {
      provider: "acp" | "claude-code";
      model: string;
      profile: string;
      agent: { executable: string; sha256: string };
      credentials?: never;
      secret?: never;
    };

export function gatewayModels(
  provider: string,
  model: string | undefined,
  c: Record<string, unknown>,
) {
  const profiles = new Map<string, GatewayProfile>();
  const secrets = new Map<string, string>();
  function add(name: string, data: Record<string, unknown>) {
    const { provider, model, credentials, secret, backupModel } = data;
    const base = name === "default";
    ok(
      /^[a-z][a-z0-9-]{0,30}$/.test(name) &&
        !profiles.has(name) &&
        typeof provider === "string" &&
        ((base && model === undefined) || (typeof model === "string" && model.length)),
    );
    if (backupModel !== undefined) {
      ok(
        typeof backupModel === "string" &&
          backupModel.length &&
          backupModel !== route(provider, model).model,
      );
      route(provider, backupModel);
    }
    if (provider === "acp" || provider === "claude-code") {
      ok(credentials === undefined && data.secrets === undefined);
      const agent = object(data.agent);
      const { executable, sha256 } = agent;
      ok(
        Object.keys(agent).length === 2 &&
          typeof executable === "string" &&
          executable.startsWith("/") &&
          !executable.includes("\0") &&
          typeof sha256 === "string" &&
          /^[a-f0-9]{64}$/.test(sha256),
      );
      ok(/^[\w~][\w./:~-]{0,127}$/.test(model ?? "default"));
      const config = {
        provider,
        model: model ?? "default",
        agent: { executable, sha256 },
      } as const;
      profiles.set(name, { ...config, profile: name });
      return config;
    }
    ok(data.agent === undefined);
    if (isSubscription(provider)) {
      ok(backupModel === undefined && (provider === "codex" || model !== undefined));
      ok(data.secrets === undefined);
      ok(/^[\w~][\w./:~-]{0,127}$/.test(model ?? defaults.codex));
      const config = {
        provider,
        model: model ?? defaults.codex,
        credentials: credentialNames(credentials),
      } as const;
      profiles.set(name, { ...config, profile: name });
      return config;
    }
    ok(credentials === undefined);
    const keys = data.secrets === undefined ? [secret] : data.secrets;
    ok(Array.isArray(keys) && keys.length && new Set(keys).size === keys.length);
    for (const key of keys) {
      ok(typeof key === "string" && /^HEXYBOT_MODEL_KEY(?:_[A-Z][A-Z0-9_]{0,39})?$/.test(key));
      ok(!secrets.has(key) || secrets.get(key) === provider);
      secrets.set(key, provider);
    }
    const config = {
      ...route(provider, model),
      ...(backupModel !== undefined ? { backupModel } : {}),
      ...(data.secrets === undefined ? {} : { secrets: keys as string[] }),
    };
    profiles.set(name, { ...config, profile: name, secret: keys[0] });
    return config;
  }
  const base = add("default", {
    provider,
    model,
    agent: c.agent,
    secrets: c.secrets,
    backupModel: c.backupModel,
    credentials: c.credentials,
    secret: "HEXYBOT_MODEL_KEY",
  });
  const entries = Object.entries(object(c.profiles === undefined ? {} : c.profiles));
  ok(entries.length <= 16);
  for (const [name, value] of entries) {
    const data = object(value);
    ok(Object.keys(data).length === (data.backupModel === undefined ? 3 : 4));
    add(name, data);
  }
  return { base, profiles };
}
