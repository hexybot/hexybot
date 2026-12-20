import type { Engine } from "./review.ts";
import { ConnectionFailure, checkTransientStatus, TransientRequestError } from "./transient.ts";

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
export async function quotaError(response: Response, provider: string) {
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
  observe?: (headers: Headers) => void,
): Engine {
  return async (system, data, signal) => {
    let status = 0;
    let retryAt: number | undefined;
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
      if (response.ok) {
        observe?.(response.headers);
        return response;
      }
      if (status === 429) retryAt = retryTime(response.headers);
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
      if (connectionFailed) throw new ConnectionFailure("Provider connection unavailable.");
      if (status === 429 && retryAt)
        throw new TransientRequestError("Provider throttled.", retryAt);
      checkTransientStatus(status);
      throw error;
    }
  };
}

const maxDelay = 24 * 60 * 60 * 1000;
function retryTime(headers: Headers) {
  const value = headers.get("retry-after");
  if (!value) return;
  const now = Date.now();
  const delay = /^\d{1,10}$/.test(value)
    ? Number(value) * 1000
    : value.endsWith(" GMT")
      ? Date.parse(value) - now
      : 0;
  if (delay > 0) return now + Math.min(delay, maxDelay);
}

export function capacity(headers: Headers, codex = false) {
  const hints = {
    primary: -1,
    secondary: -1,
    primaryUntil: 0,
    secondaryUntil: 0,
    requests: -1,
    tokens: -1,
    requestsUntil: 0,
    tokensUntil: 0,
  };
  let blocked = 0;
  let low = 0;
  const now = Date.now();
  for (const unit of ["requests", "tokens"] as const) {
    const left = headers.get(`x-ratelimit-remaining-${unit}`);
    const reset = headers.get(`x-ratelimit-reset-${unit}`);
    if (!left || !/^\d+$/.test(left) || !reset) continue;
    const parts = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+)ms)?$/.exec(reset);
    if (!parts) continue;
    const [, hours = "0", minutes = "0", seconds = "0", ms = "0"] = parts;
    const delay = +hours * 3600000 + +minutes * 60000 + +seconds * 1000 + +ms;
    if (!(delay > 0 && delay <= maxDelay)) continue;
    const until = now + Math.ceil(delay);
    if (!Number.isSafeInteger(+left)) continue;
    hints[unit] = +left;
    hints[`${unit}Until`] = until;
    if (+left === 0) blocked = Math.max(blocked, until);
    else if (+left <= (unit === "requests" ? 1 : 1024)) low = Math.max(low, until);
  }
  if (codex)
    for (const unit of ["primary", "secondary"] as const) {
      const used = headers.get(`x-codex-${unit}-used-percent`);
      const reset = headers.get(`x-codex-${unit}-reset-at`);
      if (
        !used ||
        !/^\d+(?:\.\d+)?$/.test(used) ||
        +used > 100 ||
        !reset ||
        !/^\d{10}$/.test(reset)
      )
        continue;
      const until = +reset * 1000;
      if (until <= now || until > now + 32 * maxDelay) continue;
      hints[unit] = Math.round((100 - Number(used)) * 100) / 100;
      hints[`${unit}Until`] = until;
      if (+used === 100) blocked = Math.max(blocked, until);
      else if (+used >= 95) low = Math.max(low, until);
    }
  const value = codex ? headers.get("x-codex-credits-balance") : null;
  const credits = value && /^\d{1,14}(?:\.\d{1,10})?$/.test(value) ? value : undefined;
  return { blocked, low, ...hints, credits, observed: now };
}

// Keep hints local to one gateway engine and credential. Never replay a completed call.
export function metered(
  profile: { provider: string; model: string; backupModel?: string },
  factory: (model: string, request: typeof fetch) => Engine,
): Engine {
  const models = [profile.model, ...(profile.backupModel ? [profile.backupModel] : [])].map(
    (model) => {
      const state = { blocked: 0, low: 0 };
      const engine = withQuota(
        (request) => factory(model, request),
        fetch,
        profile.provider,
        (headers) => Object.assign(state, capacity(headers)),
      );
      return { state, engine };
    },
  );
  return async (system, data, signal) => {
    signal.throwIfAborted();
    const now = Date.now();
    const ready = models.filter((m) => m.state.blocked <= now);
    const chosen = ready.find((m) => m.state.low <= now) ?? ready[0];
    if (!chosen)
      throw new TransientRequestError(
        "Model capacity unavailable.",
        Math.min(...models.map((m) => m.state.blocked)),
      );
    try {
      return await chosen.engine(system, data, signal);
    } catch (error) {
      if (error instanceof TransientRequestError && error.retryAt)
        chosen.state.blocked = error.retryAt;
      throw error;
    }
  };
}
