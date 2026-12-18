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
import { type Credential, createModels, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { credentialNames } from "./automation/models.ts";
import { ordered, withQuota } from "./credentials.ts";
import type { Engine } from "./review.ts";
import { checkTransientStatus } from "./transient.ts";

const provider = "openai-codex";
const directory = join(homedir(), ".hexybot");
type Login = Extract<Credential, { type: "oauth" }> & { reauth?: boolean };
export function vault(tenant: string, name: string, secret: string) {
  credentialNames([name]);
  if (!/^(local|[0-9]+\/[0-9]+)$/.test(tenant) || secret.length < 32)
    throw Error("Missing Codex encryption key or scope.");
  const id = `codex-${tenant.replace("/", "-")}-${name}`;
  const key = Buffer.from(hkdfSync("sha256", secret, "hexybot-codex-v1", id, 32));
  return {
    id,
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

function modelsFor(store: InMemoryCredentialStore) {
  const models = createModels({ credentials: store });
  models.setProvider(openaiCodexProvider());
  return models;
}
export const loggedIn = () => existsSync(join(directory, "codex.json"));
export async function account(action: "login" | "logout" | "status", scope?: Vault) {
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
    if (action === "logout") return save();
    return read().reauth ? "reauthentication required" : "connected";
  });
}

export async function deviceLogin(
  scope: Vault | undefined,
  show: (code: string) => void,
  signal: AbortSignal,
  current = () => true,
) {
  return withAccount(
    scope,
    async (_, save) => {
      const store = new InMemoryCredentialStore();
      await modelsFor(store).login(provider, "oauth", {
        signal,
        async prompt(p) {
          if (p.type === "select" && p.options.some((o) => o.id === "device_code"))
            return "device_code";
          throw new Error("Unexpected prompt.");
        },
        notify(event) {
          if (event.type === "device_code") {
            if (
              event.verificationUri !== "https://auth.openai.com/codex/device" ||
              !/^[A-Z0-9-]{4,32}$/.test(event.userCode)
            )
              throw Error("Invalid sign-in prompt.");
            show(event.userCode);
          }
        },
      });
      const value = await store.read(provider);
      if (value?.type !== "oauth") throw Error("No credential.");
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
): Engine {
  const models = modelsFor(new InMemoryCredentialStore());
  const model = models.getModel(provider, modelId);
  if (!model) throw Error("Unknown Codex model.");
  return ordered(
    scopes.map((scope) =>
      withQuota(
        (request) => async (system, data, signal) =>
          withAccount(
            scope,
            async (read, save) => {
              signal.throwIfAborted();
              let login = read();
              if (login.reauth) throw Error("Reauthentication required.");
              if (login.expires <= Date.now() + 60000) {
                const oauth = openaiCodexProvider().auth.oauth;
                if (!oauth) throw Error("OAuth unavailable.");
                try {
                  login = await oauth.refresh(login, signal);
                } catch (error) {
                  signal.throwIfAborted();
                  const match =
                    error instanceof Error
                      ? /^OpenAI Codex token refresh failed \((\d{3})\)/.exec(error.message)
                      : null;
                  const status = Number(match?.[1] ?? 0);
                  checkTransientStatus(status);
                  if ([400, 401, 403].includes(status)) save({ ...login, reauth: true });
                  throw Error("Codex refresh failed.");
                }
                save(login);
                signal.throwIfAborted();
              }
              const store = new InMemoryCredentialStore();
              await store.modify(provider, async () => login);
              let status = 0;
              const response = await modelsFor(store).completeSimple(
                model,
                {
                  systemPrompt: system,
                  messages: [{ role: "user", content: data, timestamp: Date.now() }],
                },
                {
                  fetch: request,
                  transport: "sse",
                  signal,
                  maxTokens: 4096,
                  maxRetries: 0,
                  timeoutMs: 85000,
                  onResponse(r) {
                    status = r.status;
                  },
                },
              );
              const updated = await store.read(provider);
              if (
                updated?.type === "oauth" &&
                (updated.refresh !== login.refresh || status === 401)
              )
                save({ ...updated, reauth: status === 401 });
              signal.throwIfAborted();
              checkTransientStatus(status);
              if (response.stopReason !== "stop") throw Error("Incomplete Codex response.");
              const u = response.usage;
              report?.(u.input + u.cacheRead + u.cacheWrite, u.output);
              return response.content
                .map((part) => (part.type === "text" ? part.text : ""))
                .join("");
            },
            signal,
          ),
        fetch,
        "codex",
        observe,
      ),
    ),
  );
}
