import type { Engine } from "./review.ts";
import { checkTransientStatus, TransientRequestError } from "./transient.ts";

export class Exhausted extends Error {
  constructor() {
    super("Model credentials exhausted.");
  }
}
export function ordered(engines: Engine[]): Engine {
  return async (system, data, signal, beforeFallback) => {
    for (const [index, engine] of engines.entries()) {
      signal.throwIfAborted();
      if (index) await beforeFallback?.();
      signal.throwIfAborted();
      try {
        const result = await engine(system, data, signal);
        signal.throwIfAborted();
        return result;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof Exhausted)) throw error;
      }
    }
    throw new Exhausted();
  };
}

// Decide from the HTTP error envelope only. Never interpret assistant text as a retry instruction.
async function quotaError(response: Response, provider: string) {
  if (response.status === 402) return true;
  if (![400, 403, 429].includes(response.status) || !response.body) return false;
  const reader = response.body.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 16384) return false;
      chunks.push(value);
    }
    const { error, base_resp } = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
    const code = error?.code ?? error?.type ?? base_resp?.status_code;
    if (typeof code !== "string" && typeof code !== "number") return false;
    if (
      [
        "insufficient_quota",
        "usage_limit_reached",
        "credits_exhausted",
        "insufficient_balance",
        "billing_hard_limit_reached",
      ].includes(String(code))
    )
      return true;
    if (provider === "pi/zai" || provider === "pi/zai-coding-cn")
      return ["1113", "1308", "1310", "1316", "1317"].includes(String(code));
    if (provider === "pi/minimax" || provider === "pi/minimax-cn")
      return ["1008", "2053", "2056"].includes(String(code));
    return false;
  } catch {
    return false;
  } finally {
    reader.releaseLock();
  }
}

export function withQuota(
  factory: (request: typeof fetch) => Engine,
  request: typeof fetch = fetch,
  provider = "",
): Engine {
  return async (system, data, signal) => {
    let status = 0;
    let exhausted = false;
    let connectionFailed = false;
    const engine = factory(async (input, init) => {
      signal.throwIfAborted();
      exhausted = false;
      status = 0;
      connectionFailed = false;
      let response: Response;
      try {
        response = await request(input, init);
      } catch (error) {
        const cause = error instanceof Error ? error.cause : undefined;
        if (
          cause &&
          typeof cause === "object" &&
          "code" in cause &&
          typeof cause.code === "string"
        ) {
          connectionFailed = ["ECONNREFUSED", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(
            cause.code,
          );
        }
        throw Error("Provider connection failed.");
      }
      status = response.status;
      if (response.ok) return response;
      try {
        exhausted = await quotaError(response, provider);
      } finally {
        void response.body?.cancel().catch(() => {});
      }
      // SDKs can read the entire error body, log it or discard the HTTP status.
      return new Response("{}", { status, headers: { "Content-Type": "application/json" } });
    });
    try {
      const result = await engine(system, data, signal);
      signal.throwIfAborted();
      if (status >= 300) throw Error("Provider rejected the request.");
      return result;
    } catch (error) {
      signal.throwIfAborted();
      if (exhausted) throw new Exhausted();
      if (connectionFailed) throw new TransientRequestError("Provider connection unavailable.");
      checkTransientStatus(status);
      throw error;
    }
  };
}
