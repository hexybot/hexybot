export class ReviewFailure extends Error {
  constructor(message: string) {
    super(message);
  }
}

export class OutputLimitError extends ReviewFailure {}

export class ReviewBlocked extends ReviewFailure {
  constructor(kind: "refused" | "permission" | "unclassified", status?: number) {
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
  }
  readonly kind: "refused" | "permission" | "unclassified";
}
export function providerFailure(status: number, afterTool = false) {
  if (!afterTool && status >= 500)
    return new ReviewFailure(`Model provider returned HTTP ${status}.`);
  return new ReviewBlocked([401, 403].includes(status) ? "permission" : "unclassified", status);
}
