import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, open, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { activeTools, serveTools } from "../agent-tools.ts";
import { digest } from "../core.ts";
import { proxySettings } from "../proxy.ts";
import type { Engine } from "../review.ts";
import type { Recovery, Session } from "./session.ts";

const replyLimit = 48 * 1024;
const wireLimit = 256 * 1024;

function record(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw new Error("Invalid ACP object.");
}

function strings(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== "string" || item.includes("\0"))
  ) {
    throw new Error("Invalid ACP string list.");
  }
  return [...value];
}

export async function pinnedExecutable(path: string, sha256: string, signal: AbortSignal) {
  const executable = await realpath(path);
  const file = await open(executable, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("ACP executable must be a regular file.");
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false, signal }))
      hash.update(chunk);
    if (hash.digest("hex") !== sha256) throw new Error("ACP executable digest mismatch.");
  } finally {
    await file.close();
  }
  return executable;
}

export function acpEngine(config: unknown, env: NodeJS.ProcessEnv, recover?: Recovery): Engine {
  const {
    model,
    executable,
    sha256,
    args = [],
    envAllowlist = [],
    proxyProfile,
    timeoutMs = 60_000,
  } = record(config);
  if (typeof executable !== "string" || !isAbsolute(executable) || executable.includes("\0")) {
    throw new Error("ACP executable must be an absolute path.");
  }
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error("ACP requires a lowercase SHA-256 digest.");
  }
  if (
    typeof timeoutMs !== "number" ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 90_000
  ) {
    throw new Error("Invalid ACP timeout.");
  }
  if (model !== undefined && (typeof model !== "string" || !/^[\w~][\w./:~-]{0,127}$/.test(model)))
    throw new Error("Invalid ACP model.");
  const argv = strings(args);
  const childEnv: NodeJS.ProcessEnv = Object.create(null);
  for (const key of strings(envAllowlist)) {
    if (
      !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) ||
      /(?:^|__)(?:CONTEXT7_API_KEY|BRAVE_SEARCH_API_KEY|TAVILY_API_KEY|EXA_API_KEY|FIRECRAWL_API_KEY|SERPER_API_KEY|JINA_API_KEY|PARALLEL_API_KEY|SEARXNG_URL|HEXYBOT_CUSTOM_SEARCH_URL|HEXYBOT_(?:REPOSITORY_)?(?:KNOWLEDGE|MCP_CONNECTIONS))$/i.test(
        key,
      )
    )
      throw new Error("Invalid ACP environment variable name.");
    if (Object.hasOwn(env, key)) childEnv[key] = env[key];
  }

  if (proxyProfile !== undefined) {
    if (typeof proxyProfile !== "string" || !/^[a-z][a-z0-9-]{0,30}$/.test(proxyProfile))
      throw Error("Invalid ACP proxy profile.");
    Object.assign(childEnv, proxySettings(`acp/${proxyProfile}`, env));
  }
  return async (system, data, caller) => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([caller, deadline]);
    try {
      signal.throwIfAborted();
      const path = await pinnedExecutable(executable, sha256, signal);
      signal.throwIfAborted();
      if (recover)
        return await recover(
          digest([
            1,
            ...(model ? [model] : []),
            path,
            sha256,
            argv,
            childEnv,
            system,
            data,
            ...(activeTools.getStore()?.names() ?? []),
          ]),
          (session) =>
            prompt(path, argv, childEnv, session.cwd, system, data, signal, model, session),
        );
      const cwd = await mkdtemp(join(tmpdir(), "hexybot-acp-"));
      try {
        signal.throwIfAborted();
        return await prompt(path, argv, childEnv, await realpath(cwd), system, data, signal, model);
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    } catch (error) {
      if (caller.aborted) throw new Error("ACP review cancelled.");
      if (deadline.aborted) throw new Error("ACP review timed out.");
      throw error;
    }
  };
}

async function prompt(
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  system: string,
  data: string,
  signal: AbortSignal,
  model?: string,
  session?: Session,
) {
  signal.throwIfAborted();
  const gateway = activeTools.getStore();
  const server = gateway ? await serveTools(gateway) : undefined;
  try {
    return await runPrompt(
      executable,
      args,
      env,
      cwd,
      system,
      gateway?.prompt(data) ?? data,
      signal,
      server,
      model,
      session,
    );
  } finally {
    await server?.close();
  }
}
async function runPrompt(
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  system: string,
  data: string,
  signal: AbortSignal,
  server: Awaited<ReturnType<typeof serveTools>> | undefined,
  model?: string,
  session?: Session,
) {
  signal.throwIfAborted();
  const group = process.platform !== "win32";
  const child = spawn(executable, args, {
    cwd,
    env,
    detached: group,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  let sessionId: string | undefined;
  let cancel = () => {};
  let cancellationTimer: NodeJS.Timeout | undefined;
  try {
    signal.throwIfAborted();
    return await new Promise<string>((resolve, reject) => {
      let requestId = 1;
      const promptId = model && model !== "default" ? 4 : 3;
      let modelOption: string | undefined;
      let finished = false;
      let wireBytes = 0;
      let replyBytes = 0;
      let pending = Buffer.alloc(0);
      const reply: string[] = [];
      const fail = (message: string) => {
        finished = true;
        reject(new Error(message));
      };
      const send = (fields: object) =>
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...fields })}\n`);
      const request = (method: string, params: object) => send({ id: requestId, method, params });

      function receive(line: Buffer) {
        const message = record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line)));
        if (message.jsonrpc !== "2.0") throw new Error();
        if (typeof message.method === "string") {
          if (
            typeof message.id === "number" ||
            typeof message.id === "string" ||
            message.id === null
          ) {
            if (message.method === "session/request_permission") {
              send({ id: message.id, result: { outcome: { outcome: "cancelled" } } });
            } else {
              send({ id: message.id, error: { code: -32601, message: "Method not supported" } });
            }
          } else if (message.method === "session/update" && requestId === promptId) {
            const params = record(message.params);
            if (params.sessionId !== sessionId) return;
            const update = record(params.update);
            if (update.sessionUpdate !== "agent_message_chunk") return;
            const content = record(update.content);
            if (content.type !== "text" || typeof content.text !== "string") throw new Error();
            replyBytes += Buffer.byteLength(content.text);
            if (replyBytes > replyLimit) return fail("ACP reply exceeds limit.");
            reply.push(content.text);
          }
          return;
        }

        if (message.id !== requestId) throw new Error();
        if ("error" in message) return fail("ACP agent rejected a request.");
        const result = record(message.result);
        switch (requestId) {
          case 1: {
            if (result.protocolVersion !== 1) return fail("Unsupported ACP protocol version.");
            requestId++;
            const caps = record(result.agentCapabilities ?? {});
            const mcpServers = server
              ? [record(caps.mcpCapabilities ?? {}).http === true ? server.http : server.stdio]
              : [];
            if (session) {
              const resume = record(caps.sessionCapabilities ?? {}).resume;
              const method =
                resume && typeof resume === "object" && !Array.isArray(resume)
                  ? "session/resume"
                  : caps.loadSession === true
                    ? "session/load"
                    : undefined;
              if (!method) return fail("Agent does not support recovery.");
              if (session.id) {
                request(method, { cwd, mcpServers, sessionId: session.id });
                break;
              }
            }
            request("session/new", { cwd, mcpServers });
            break;
          }
          case 2:
            if (session?.id) {
              if (result.sessionId !== undefined && result.sessionId !== session.id)
                throw new Error();
              sessionId = session.id;
            } else {
              if (typeof result.sessionId !== "string" || !result.sessionId) throw new Error();
              sessionId = result.sessionId;
              session?.save(sessionId);
            }
            requestId++;
            if (promptId === 4) {
              const options = Array.isArray(result.configOptions) ? result.configOptions : [];
              const option = options.find(
                (o) => o?.category === "model" && typeof o.id === "string",
              );
              modelOption = option?.id;
              if (option)
                request("session/set_config_option", {
                  sessionId,
                  configId: option.id,
                  value: model,
                });
              else request("session/set_model", { sessionId, modelId: model });
            } else sendPrompt();
            break;
          case 3:
            if (promptId === 4) {
              if (modelOption !== undefined) {
                const options = Array.isArray(result.configOptions) ? result.configOptions : [];
                const selected = options.filter((o) => o?.id === modelOption);
                if (selected.length !== 1 || selected[0].currentValue !== model)
                  return fail("ACP model selection was not confirmed.");
              }
              requestId++;
              sendPrompt();
              break;
            }
            finishReply(result);
            break;
          case 4:
            finishReply(result);
            break;
        }
      }
      function sendPrompt() {
        request("session/prompt", {
          sessionId,
          prompt: [
            ...(session?.id
              ? [
                  {
                    type: "text",
                    text: "Continue the interrupted review. Return a complete replacement JSON response for the unchanged input below.",
                  },
                ]
              : []),
            { type: "text", text: system },
            { type: "text", text: data },
          ],
        });
      }
      function finishReply(result: Record<string, unknown>) {
        if (result.stopReason !== "end_turn" || !replyBytes) {
          return fail("ACP agent returned an incomplete reply.");
        }
        finished = true;
        resolve(reply.join(""));
      }

      cancel = () => {
        if (finished) return;
        if (sessionId) {
          send({ method: "session/cancel", params: { sessionId } });
          // Give the cancellation notification a short opportunity to reach the agent.
          cancellationTimer = setTimeout(() => fail("ACP review interrupted."), 100);
        } else {
          fail("ACP review interrupted.");
        }
      };
      child.on("error", () => fail("ACP agent could not start."));
      child.stdin.on("error", () => fail("ACP agent input closed."));
      child.stdout.on("error", () => fail("ACP agent output failed."));
      child.stdout.on("end", () => {
        if (!finished) fail("ACP agent closed before completing the reply.");
      });
      child.stdout.on("data", (chunk: Buffer) => {
        if (finished || signal.aborted) return;
        wireBytes += chunk.length;
        if (wireBytes > wireLimit) return fail("ACP output exceeds limit.");
        pending = Buffer.concat([pending, chunk]);
        try {
          let newline = pending.indexOf(10);
          while (!finished && newline !== -1) {
            const line = pending.subarray(0, newline);
            pending = pending.subarray(newline + 1);
            receive(line);
            newline = pending.indexOf(10);
          }
        } catch {
          fail("Invalid ACP response.");
        }
      });
      signal.addEventListener("abort", cancel, { once: true });
      request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    clearTimeout(cancellationTimer);
    if (group && child.pid !== undefined) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    } else {
      child.kill("SIGKILL");
    }
    child.stdin.destroy();
    child.stdout.destroy();
    await exited;
  }
}
