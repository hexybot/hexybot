import { randomUUID } from "node:crypto";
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
import type { Engine } from "./review.ts";

const provider = "openai-codex";
const directory = join(homedir(), ".hexybot");
const filename = join(directory, "codex.json");

// One local user per machine. Never read another client's auth files.
async function withAccount<T>(
  action: "login" | "logout" | "review",
  work: (store: InMemoryCredentialStore) => Promise<T>,
) {
  if (process.env.CI || process.env.GITHUB_ACTIONS || !process.getuid)
    throw new Error("Local POSIX login only.");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const folder = lstatSync(directory);
  if (!folder.isDirectory() || folder.uid !== process.getuid() || (folder.mode & 0o077) !== 0)
    throw new Error("Private home directory required.");
  const lock = join(directory, "codex.lock");
  mkdirSync(lock, { mode: 0o700 });
  try {
    const store = new InMemoryCredentialStore();
    if (action === "review") {
      const file = lstatSync(filename);
      if (!file.isFile() || file.uid !== process.getuid() || (file.mode & 0o077) !== 0)
        throw new Error("Insecure login file.");
      const credential: Credential = JSON.parse(readFileSync(filename, "utf8"));
      if (credential.type !== "oauth" || !credential.refresh || !credential.access)
        throw new Error("Invalid login.");
      await store.modify(provider, async () => credential);
    }
    try {
      return await work(store);
    } finally {
      const updated = await store.read(provider);
      if (action === "logout") rmSync(filename, { force: true });
      else if (updated?.type === "oauth") {
        const tmp = join(directory, randomUUID());
        try {
          writeFileSync(tmp, JSON.stringify(updated), { mode: 0o600, flag: "wx" });
          renameSync(tmp, filename);
        } finally {
          rmSync(tmp, { force: true });
        }
      }
    }
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function modelsFor(store: InMemoryCredentialStore) {
  const models = createModels({ credentials: store });
  models.setProvider(openaiCodexProvider());
  return models;
}
export const loggedIn = () => existsSync(filename);
export async function account(action: "login" | "logout") {
  if (action === "login" && (!process.stdin.isTTY || !process.stderr.isTTY))
    throw new Error("Interactive login required.");
  await withAccount(action, async (store) => {
    if (action === "logout") return;
    await modelsFor(store).login(provider, "oauth", {
      signal: AbortSignal.timeout(600000),
      async prompt(p) {
        if (p.type === "select" && p.options.some((o) => o.id === "device_code"))
          return "device_code";
        throw new Error("Unexpected prompt.");
      },
      notify(event) {
        if (event.type === "device_code")
          console.error(`Open ${event.verificationUri} and enter ${event.userCode} to sign in.`);
      },
    });
  });
}
export function codex(modelId: string): Engine {
  return (system, data, signal) =>
    withAccount("review", async (store) => {
      const models = modelsFor(store);
      const model = models.getModel(provider, modelId);
      if (!model) throw new Error("Unknown Codex model.");
      const response = await models.completeSimple(
        model,
        {
          systemPrompt: system,
          messages: [{ role: "user", content: data, timestamp: Date.now() }],
        },
        { signal, maxTokens: 4096, maxRetries: 0, timeoutMs: 85000 },
      );
      if (response.stopReason !== "stop") throw new Error("Incomplete Codex response.");
      return response.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    });
}
