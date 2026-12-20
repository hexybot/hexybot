import { checkPublication } from "../security-scan.ts";
import { checkTransientStatus, TransientRequestError } from "../transient.ts";

const origin = "https://api.github.com";
const maxBytes = 16 * 1024 * 1024;

export function requireValue(condition: unknown): asserts condition {
  if (!condition) throw new Error("GitHub response or request was rejected.");
}

export function object(value: unknown): Record<string, unknown> {
  requireValue(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

export function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function sameName(value: unknown, name: string): boolean {
  return typeof value === "string" && value.toLowerCase() === name.toLowerCase();
}

export function hasNext(link: string | null): boolean {
  return /;\s*rel\s*=\s*"next"/i.test(link ?? "");
}

export class GitHubStatusError extends Error {
  readonly status: number;
  constructor(status: number, operation = "API read") {
    super(`GitHub ${operation} returned HTTP ${status}.`);
    this.status = status;
  }
}

function seconds(header: string | null) {
  return header && /^\d+$/.test(header) ? Number(header) : NaN;
}

function rateLimitRetryAt(response: Response) {
  const now = Date.now();
  const delay = seconds(response.headers.get("retry-after"));
  const after = now + delay * 1000;
  const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
  if (
    response.status !== 429 &&
    !(response.status === 403 && (exhausted || Number.isSafeInteger(after)))
  ) {
    return undefined;
  }
  const reset = exhausted ? seconds(response.headers.get("x-ratelimit-reset")) * 1000 : NaN;
  const deadlines = [after, reset].filter((time) => Number.isSafeInteger(time) && time > now);
  return deadlines.length ? Math.max(...deadlines) : now + 60_000;
}

export class Rest {
  private readonly token: string;
  private readonly request: typeof fetch;

  constructor(token: string, request: typeof fetch) {
    this.token = token;
    this.request = request;
  }

  async json(
    path: string,
    body?:
      | { query: string; variables: Record<string, unknown> }
      | {
          body: string;
          event?: "COMMENT" | "REQUEST_CHANGES";
          commit_id?: string;
          comments?: import("../findings.ts").InlineComment[];
        },
    signal = AbortSignal.timeout(15_000),
    method: "POST" | "PATCH" = "POST",
    ifMatch?: string,
  ): Promise<{ data: unknown; next: boolean; etag?: string; cursor?: string }> {
    if (body && "body" in body) {
      checkPublication(body.body, this.token);
      for (const comment of body.comments ?? []) checkPublication(comment.body, this.token);
    }
    try {
      const response = await this.request(origin + path, {
        method: body ? method : "GET",
        redirect: "error",
        signal,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(ifMatch && { "If-Match": ifMatch }),
          ...(body && { "Content-Type": "application/json" }),
        },
        body: body && JSON.stringify(body),
      });
      if (
        response.status !==
        (body && method === "POST" && !("query" in body) && !body.event ? 201 : 200)
      ) {
        void response.body?.cancel().catch(() => {});
        if (!body) {
          const retryAt = rateLimitRetryAt(response);
          if (retryAt !== undefined)
            throw new TransientRequestError("GitHub read rate limit reached.", retryAt);
          checkTransientStatus(response.status);
        }
        throw new GitHubStatusError(response.status, body ? "comment " + method : "API read");
      }
      requireValue(response.body);
      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8", { fatal: true });
      const parts: string[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          requireValue(size <= maxBytes);
          parts.push(decoder.decode(value, { stream: true }));
        }
        parts.push(decoder.decode());
      } finally {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      const etag = response.headers.get("etag");
      const link = response.headers.get("link");
      const next = hasNext(link);
      const target = link?.match(/<([^<>]+)>;\s*rel\s*=\s*"next"/i)?.[1];
      const cursor = target && next ? new URL(target, origin).searchParams.get("after") : null;
      return {
        data: JSON.parse(parts.join("")),
        ...(etag?.startsWith('"') ? { etag } : {}),
        next,
        ...(cursor && cursor.length <= 1024 ? { cursor } : {}),
      };
    } catch (error) {
      if (error instanceof TransientRequestError || error instanceof GitHubStatusError) throw error;
      throw new Error("GitHub API request failed.");
    }
  }
}
