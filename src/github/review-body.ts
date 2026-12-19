import type { Authorization, Context } from "../github.ts";

export const reviewByteLimit = 65_536;
export const completeCoverage = "<!-- hexybot-coverage:complete -->";

export function reviewFrame(
  ctx: Context,
  auth: Authorization,
  requestId: number | string,
  fullCoverage: boolean,
) {
  const marker = `<!-- ${ctx.reviewFailure ? "hexybot-review-failed" : "hexybot-review"}:${requestId}:${auth.head}:${auth.base} -->`;
  const prefix = ctx.since
    ? `Limited to PR files changed since ${ctx.since.slice(0, 12)}.\n\n`
    : "";
  const coverage = ctx.automatic && !ctx.since && fullCoverage ? `${completeCoverage}\n\n` : "";
  return { marker, prefix, suffix: `\n\n${coverage}${marker}` };
}

export function reviewBudget(ctx: Context, auth: Authorization) {
  // Allow the longest eligible peer ID and a coverage receipt. The publisher
  // decides peer identity and coverage independently at write time.
  const { prefix, suffix } = reviewFrame(ctx, auth, `peer-${Number.MAX_SAFE_INTEGER}`, true);
  return reviewByteLimit - Buffer.byteLength(prefix + suffix);
}
