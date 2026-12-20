import { ConnectionFailure } from "./transient.ts";

export class ReviewFailure extends Error {
  constructor(message: string) {
    super(message);
  }
}

export class OutputLimitError extends ReviewFailure {}

export class ReviewBlocked extends ReviewFailure {
  constructor(kind: "refused" | "permission" | "unclassified", status?: number, filtered = false) {
    super(
      status
        ? `Model provider returned HTTP ${status}.`
        : {
            refused: "Model provider declined the request.",
            permission: "Model provider denied access.",
            unclassified: "Model provider returned an unrecognized response.",
          }[kind],
    );
    this.kind = kind;
    this.diagnostic = filtered && kind === "refused" ? "filtered" : kind;
  }
  readonly diagnostic: "filtered" | ReviewBlocked["kind"];
  readonly kind: "refused" | "permission" | "unclassified";
}
export function providerFailure(status: number, afterTool = false) {
  if (!afterTool && status >= 500)
    return new ReviewFailure(`Model provider returned HTTP ${status}.`);
  return new ReviewBlocked([401, 403].includes(status) ? "permission" : "unclassified", status);
}

// Keep the blocking category separate from operator-facing diagnostics.
export function checkCompletion(stop?: string, raw?: string) {
  if (
    [stop, raw].some(
      (reason) => reason === "content_filter" || reason === "incomplete.content_filter",
    )
  )
    throw new ReviewBlocked("refused", undefined, true);
  if (stop === "length")
    throw new OutputLimitError("Model provider reached its output token limit.");
}
export function responseOutcome(answer: string, expectsJson = true) {
  try {
    return JSON.parse(answer)?.refusal ? "refused" : "ok";
  } catch {
    return expectsJson ? "invalid-json" : "ok";
  }
}
export function failureOutcome(error: unknown): string {
  if (error instanceof ReviewBlocked) return error.diagnostic;
  if (error instanceof OutputLimitError) return "truncated";
  if (error instanceof ConnectionFailure) return "transport";
  if (error instanceof Error && error.name === "TimeoutError") return "timeout";
  return "failed";
}
