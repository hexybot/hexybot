import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type Credential,
  createModels,
  getSupportedThinkingLevels,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { credentialNames } from "./automation/models.ts";
import { type Subscription, subscriptions } from "./automation/subscriptions.ts";
import { recordModelUsage } from "./model-usage.ts";
import { ordered, withQuota } from "./provider-credentials.ts";
import { providerNetwork } from "./proxy.ts";
import type { Engine } from "./review.ts";
import { checkCompletion, providerFailure, ReviewBlocked } from "./review-errors.ts";
import { checkTransientStatus } from "./transient.ts";

const catalog = builtinModels();
export function subscriptionModels(kind: Subscription) {
  return catalog.getModels(subscriptions[kind].id).map((m) => m.id);
}
const directory = join(homedir(), ".hexybot");
type Login = Extract<Credential, { type: "oauth" }> & { reauth?: boolean };
export function vault(tenant: string, name: string, secret: string, kind: Subscription = "codex") {
  credentialNames([name]);
  if (!/^(local|[0-9]+\/[0-9]+)$/.test(tenant) || secret.length < 32)
    throw Error("Missing Codex encryption key or scope.");
  const id = `${kind.replace("/", "-")}-${tenant.replace("/", "-")}-${name}`;
  const key = Buffer.from(hkdfSync("sha256", secret, "hexybot-codex-v1", id, 32));
  return {
    id,
    kind,
    encrypt(value: Login) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      return Buffer.concat([
        iv,
        cipher.update(JSON.stringify(value)),
        cipher.final(),
        cipher.getAuthTag(),
      ]).toString("base64");
    },
    decrypt(text: string): Login {
      const bytes = Buffer.from(text, "base64");
      const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(-16));
      return JSON.parse(
        Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString(),
      );
    },
  };
}
export function localLogin(kind: Subscription) {
  if (kind === "codex") return undefined;
  return {
    kind,
    id: kind.replace("/", "-"),
    encrypt: (value: Login) => JSON.stringify(value),
    decrypt: (raw: string): Login => JSON.parse(raw),
  };
}
type Vault = ReturnType<typeof vault>;
const pending = new Map<string, Promise<void>>();
async function withAccount<T>(
  scope: Vault | undefined,
  work: (read: () => Login, save: (value?: Login) => void) => Promise<T>,
  signal?: AbortSignal,
) {
  if (process.env.CI || process.env.GITHUB_ACTIONS || !process.getuid)
    throw Error("Local POSIX login only.");
  const id = scope?.id ?? "codex";
  const filename = join(directory, `${id}.json`);
  const lock = join(directory, `${id}.lock`);
  const prior = pending.get(id);
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  // An aborted waiter must never let a later caller overtake the current owner.
  const tail = prior ? prior.then(() => next) : next;
  pending.set(id, tail);
  void tail.then(() => {
    if (pending.get(id) === tail) pending.delete(id);
  });
  try {
    if (prior && signal) {
      signal.throwIfAborted();
      let abort!: () => void;
      const cancelled = new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
      });
      signal.addEventListener("abort", abort, { once: true });
      try {
        await Promise.race([prior, cancelled]);
      } finally {
        signal.removeEventListener("abort", abort);
      }
    } else await prior;
    signal?.throwIfAborted();
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const folder = lstatSync(directory);
    const uid = process.getuid();
    if (!folder.isDirectory() || folder.uid !== uid || (folder.mode & 0o077) !== 0)
      throw Error("Private home directory required.");
    mkdirSync(lock, { mode: 0o700 });
    function read() {
      const file = lstatSync(filename);
      if (!file.isFile() || file.uid !== uid || (file.mode & 0o077) !== 0)
        throw Error("Insecure login file.");
      const raw = readFileSync(filename, "utf8");
      const value: Login = scope ? scope.decrypt(raw) : JSON.parse(raw);
      if (
        value.type !== "oauth" ||
        typeof value.refresh !== "string" ||
        !value.refresh ||
        typeof value.access !== "string" ||
        !value.access ||
        !Number.isFinite(value.expires)
      )
        throw Error("Invalid login.");
      return value;
    }
    function save(value?: Login) {
      if (!value) return rmSync(filename, { force: true });
      const tmp = join(directory, randomUUID());
      try {
        writeFileSync(tmp, scope ? scope.encrypt(value) : JSON.stringify(value), {
          mode: 0o600,
          flag: "wx",
        });
        renameSync(tmp, filename);
      } finally {
        rmSync(tmp, { force: true });
      }
    }
    try {
      return await work(read, save);
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  } finally {
    release();
  }
}

function modelsFor(store: InMemoryCredentialStore, provider: string) {
  const models = createModels({ credentials: store });
  const config = catalog.getProvider(provider);
  if (!config?.auth.oauth?.isSubscription) throw Error("Unknown subscription.");
  models.setProvider({ ...config, auth: { oauth: config.auth.oauth } });
  return models;
}
export const loggedIn = () => existsSync(join(directory, "codex.json"));
export async function account(
  action: "login" | "logout" | "status",
  scope?: Vault,
  current = () => true,
) {
  if (action === "login" && (!process.stdin.isTTY || !process.stderr.isTTY))
    throw new Error("Interactive login required.");
  if (action === "login")
    return deviceLogin(
      scope,
      (code) =>
        console.error(`Open https://auth.openai.com/codex/device and enter ${code} to sign in.`),
      AbortSignal.timeout(600000),
    );
  return withAccount(scope, async (read, save) => {
    if (!current()) throw Error("Stale request.");
    if (action === "logout") return save();
    return read().reauth ? "reauthentication required" : "connected";
  });
}

export async function deviceLogin(
  scope: Vault | undefined,
  show: (code: string, url: string) => void,
  signal: AbortSignal,
  current = () => true,
  manual?: (signal: AbortSignal) => Promise<string>,
  verify?: () => Promise<void>,
  env: NodeJS.ProcessEnv = process.env,
) {
  return withAccount(
    scope,
    async (_, save) => {
      const store = new InMemoryCredentialStore();
      const { id: provider, hosts } = subscriptions[scope?.kind ?? "codex"];
      await providerNetwork(
        scope?.kind ?? "codex",
        () =>
          modelsFor(store, provider).login(provider, "oauth", {
            signal,
            async prompt(p) {
              if (p.type === "select" && p.options.some((o) => o.id === "device_code"))
                return "device_code";
              if (provider === "github-copilot" && p.type === "text") return "";
              if (provider === "openai" && p.type === "manual_code" && manual)
                return manual(p.signal ?? signal);
              throw new Error("Unexpected prompt.");
            },
            notify(event) {
              if (event.type !== "device_code" && event.type !== "auth_url") return;
              const url = new URL(event.type === "device_code" ? event.verificationUri : event.url);
              if (
                url.protocol !== "https:" ||
                !hosts.includes(url.host) ||
                url.username ||
                url.password
              )
                throw Error("Invalid sign-in origin.");
              if (event.type === "auth_url") {
                if (provider !== "openai" || url.pathname !== "/api/accounts/authorize")
                  throw Error("Unexpected browser login.");
                show("", url.href);
              } else {
                if (
                  (provider === "openai-codex" &&
                    url.href !== "https://auth.openai.com/codex/device") ||
                  !/^[a-zA-Z0-9-]{4,32}$/.test(event.userCode)
                )
                  throw Error("Invalid sign-in prompt.");
                show(event.userCode, url.href);
              }
            },
          }),
        env,
      );
      const value = await store.read(provider);
      if (value?.type !== "oauth") throw Error("No credential.");
      await verify?.();
      signal.throwIfAborted();
      if (!current()) throw Error("Stale enrollment.");
      save(value);
    },
    signal,
  );
}

export function codex(
  modelId: string,
  scopes: (Vault | undefined)[] = [undefined],
  observe?: (headers: Headers) => void,
  report?: (input: number, output: number) => void,
  env: NodeJS.ProcessEnv = process.env,
): Engine {
  const kind = scopes[0]?.kind ?? "codex";
  if (!scopes.length || scopes.some((s) => (s?.kind ?? "codex") !== kind))
    throw Error("Mixed subscriptions.");
  const provider = subscriptions[kind].id;
  const models = modelsFor(new InMemoryCredentialStore(), provider);
  const model = models.getModel(provider, modelId);
  if (!model) throw Error(`Unknown ${subscriptions[kind].title} model.`);
  const effort = kind === "codex" ? env.HEXYBOT_CODEX_REASONING_EFFORT : undefined;
  const reasoning =
    effort === undefined
      ? undefined
      : getSupportedThinkingLevels(model).find((level) => level === effort);
  if (effort !== undefined && reasoning === undefined)
    throw Error("Unsupported Codex reasoning effort for this model.");
  return ordered(
    scopes.map((scope) =>
      withQuota(
        (request) => async (system, data, signal) =>
          withAccount(
            scope,
            async (read, save) => {
              signal.throwIfAborted();
              let login = read();
              if (login.reauth) throw new ReviewBlocked("permission");
              if (login.expires <= Date.now() + 60000) {
                const oauth = models.getProvider(provider)?.auth.oauth;
                if (!oauth) throw Error("OAuth unavailable.");
                try {
                  login = await providerNetwork(kind, () => oauth.refresh(login, signal), env);
                } catch (error) {
                  signal.throwIfAborted();
                  const match =
                    error instanceof Error
                      ? /^OpenAI Codex token refresh failed \((\d{3})\)/.exec(error.message)
                      : null;
                  const status = Number(match?.[1] ?? 0);
                  checkTransientStatus(status);
                  if ([400, 401, 403].includes(status)) {
                    save({ ...login, reauth: true });
                    throw new ReviewBlocked("permission", status);
                  }
                  throw Error(`${subscriptions[kind].title} refresh failed.`);
                }
                save(login);
                signal.throwIfAborted();
              }
              const store = new InMemoryCredentialStore();
              await store.modify(provider, async () => login);
              let status = 0;
              const response = await providerNetwork(
                kind,
                () =>
                  modelsFor(store, provider).completeSimple(
                    model,
                    {
                      systemPrompt: system,
                      messages: [{ role: "user", content: data, timestamp: Date.now() }],
                    },
                    {
                      fetch: request,
                      transport: "sse",
                      ...(reasoning && reasoning !== "off" && { reasoning }),
                      signal,
                      maxTokens: 4096,
                      maxRetries: 0,
                      timeoutMs: 85000,
                      onResponse(r) {
                        status = r.status;
                      },
                    },
                  ),
                env,
              );
              recordModelUsage(response.usage);
              const updated = await store.read(provider);
              if (
                updated?.type === "oauth" &&
                (updated.refresh !== login.refresh || status === 401)
              )
                save({ ...updated, reauth: status === 401 });
              signal.throwIfAborted();
              checkTransientStatus(status);
              if (status >= 300) throw providerFailure(status);
              checkCompletion(response.stopReason, response.rawStopReason);
              if (response.stopReason !== "stop")
                throw Error(`Incomplete ${subscriptions[kind].title} response.`);
              const u = response.usage;
              report?.(u.input + u.cacheRead + u.cacheWrite, u.output);
              return response.content
                .map((part) => (part.type === "text" ? part.text : ""))
                .join("");
            },
            signal,
          ),
        fetch,
        kind,
        observe,
      ),
    ),
  );
}
