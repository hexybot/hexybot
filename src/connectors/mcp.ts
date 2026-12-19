import { chunks, https, id, json, limit, parse, record, redact, secret, send } from "./http.ts";

const version = "2025-11-25";

async function reply(response: Response, expectedId: number): Promise<unknown> {
  const type = response.headers.get("content-type")?.split(";")[0]?.trim();
  if (type === "application/json") {
    return result(await json(response), expectedId);
  }
  if (type !== "text/event-stream") {
    void response.body?.cancel().catch(() => {});
    throw new Error("Unsupported MCP response type");
  }
  let pending = "";
  for await (const chunk of chunks(response)) {
    pending += chunk;
    for (;;) {
      const delimiter = /\r?\n\r?\n/.exec(pending);
      if (!delimiter) break;
      const frame = pending.slice(0, delimiter.index);
      pending = pending.slice(delimiter.index + delimiter[0].length);
      const data = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (!data) continue;
      const message = record(parse(data));
      if (
        message.id === undefined &&
        typeof message.method === "string" &&
        message.method.startsWith("notifications/")
      )
        continue;
      return result(message, expectedId);
    }
  }
  throw new Error("Missing MCP response");
}

function result(value: unknown, expectedId: number): unknown {
  const message = record(value);
  if (
    message.jsonrpc !== "2.0" ||
    message.id !== expectedId ||
    Object.hasOwn(message, "error") ||
    !Object.hasOwn(message, "result")
  )
    throw new Error("Invalid MCP response");
  return message.result;
}

function clean(value: unknown, secrets: string[], depth = 0): unknown {
  if (depth > 32) throw new Error("MCP result exceeded nesting limits");
  if (typeof value === "string") return redact(value, secrets);
  if (Array.isArray(value)) return value.map((item) => clean(item, secrets, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        redact(key, secrets),
        clean(item, secrets, depth + 1),
      ]),
    );
  }
  return value;
}

export async function mcp(
  config: Record<string, unknown>,
  input: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
) {
  const name = id(input.tool);
  const tools = record(config.tools);
  if (!Object.hasOwn(tools, name) || Object.hasOwn(input, "arguments"))
    throw new Error("MCP diagnostic is not allowed");
  const tool = record(tools[name]);
  if (tool.readOnly !== true) throw new Error("MCP diagnostic is not read-only");
  const args = record(tool.arguments);
  const endpoint = https(config.endpoint);
  const token = secret(env, config.tokenEnv);
  return callTool(request, endpoint, name, args, token);
}

// Anonymous access is confined to a fixed public service and operation.
export function deepWiki(request: typeof fetch, repoName: string, question: string) {
  return callTool(request, new URL("https://mcp.deepwiki.com/mcp"), "ask_wiki_question", {
    repoName,
    question,
  });
}

async function callTool(
  request: typeof fetch,
  endpoint: URL,
  name: string,
  args: Record<string, unknown>,
  token?: string,
) {
  const credentials = token ? [token] : [];
  const headers = new Headers({
    ...(token ? { authorization: "Bearer " + token } : {}),
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  });
  const post = (message: object) => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    if (new TextEncoder().encode(body).length > limit)
      throw new Error("MCP request exceeded limits");
    return send(request, endpoint, { method: "POST", headers: new Headers(headers), body });
  };
  const init = await post({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: version,
      capabilities: {},
      clientInfo: { name: "hexybot", version: "0.0.0" },
    },
  });
  const greeting = record(await reply(init, 1));
  if (
    greeting.protocolVersion !== version ||
    !Object.hasOwn(record(greeting.capabilities), "tools")
  )
    throw new Error("Unsupported MCP server capabilities");
  headers.set("MCP-Protocol-Version", version);
  const session = init.headers.get("Mcp-Session-Id");
  if (session !== null) {
    if (!/^[!-~]{1,512}$/.test(session)) throw new Error("Invalid MCP session");
    credentials.push(session);
    headers.set("Mcp-Session-Id", session);
  }
  const ready = await post({ method: "notifications/initialized" });
  void ready.body?.cancel().catch(() => {});
  if (ready.status !== 202) throw new Error("MCP server rejected initialization");
  const diagnostics = record(
    await reply(
      await post({
        id: 2,
        method: "tools/call",
        params: { name, arguments: args },
      }),
      2,
    ),
  );
  if (diagnostics.isError === true) throw new Error("MCP diagnostic failed");
  return clean(diagnostics, credentials);
}
