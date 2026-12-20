import { type Snapshot, snapshot } from "./core.ts";
import type { ContextGap } from "./findings.ts";
import type { Personality } from "./personality.ts";
import {
  type Engine,
  extendedHostedReview,
  OutputLimitError,
  ReviewFailure,
  type Route,
  review,
} from "./review.ts";
import { ReviewBlocked } from "./review-errors.ts";

export const reviewBatchBytes = 12 * 1024;

type File = Snapshot["files"][number];
const size = (files: File[]) => Buffer.byteLength(JSON.stringify(files));

// Preserve both diff sides and original line numbers when a hunk exceeds the budget.
function splitHunk(patch: string) {
  const [header = "", ...rows] = patch.replace(/\n$/, "").split("\n");
  const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header);
  if (!range) return [patch];
  let oldLine = Number(range[1]) + Number(range[2] === "0");
  let newLine = Number(range[3]) + Number(range[4] === "0");
  const slices: string[] = [];
  let block: string[] = [],
    before = 0,
    after = 0,
    bytes = 0;
  function flush() {
    if (!block.length) return;
    slices.push(
      `@@ -${oldLine - Number(!before)},${before} +${newLine - Number(!after)},${after} @@\n${block.join("\n")}`,
    );
    oldLine += before;
    newLine += after;
    block = [];
    before = after = bytes = 0;
  }
  for (const row of rows) {
    const rowBytes = Buffer.byteLength(JSON.stringify(row)) + 8;
    if (!row.startsWith("\\") && bytes + rowBytes > 9 * 1024) flush();
    block.push(row);
    if (row.startsWith(" ") || row.startsWith("-")) before++;
    if (row.startsWith(" ") || row.startsWith("+")) after++;
    bytes += rowBytes;
  }
  flush();
  return slices;
}

export async function reviewBatches(
  input: Snapshot,
  engine: Engine,
  maxCalls: number,
  style?: Personality,
  warn?: (error: unknown) => void,
  route?: Route,
) {
  const batches: Snapshot["files"][] = [];
  let skipped = false;
  for (const file of input.files) {
    const parts =
      size([file]) <= reviewBatchBytes
        ? [file]
        : file.patch
            .split(/\n(?=@@ )/)
            .flatMap((patch) =>
              Buffer.byteLength(JSON.stringify(patch)) > 10 * 1024 ? splitHunk(patch) : [patch],
            )
            .flatMap((patch) => {
              const scoped = snapshot([{ path: file.path, patch }], "review");
              if (!scoped.files.length) skipped = true;
              return scoped.files;
            });
    for (const part of parts) {
      if (size([part]) > reviewBatchBytes) {
        skipped = true;
        continue;
      }
      const batch = batches.at(-1);
      const prior = batch?.at(-1);
      const joined =
        prior?.path === part.path
          ? {
              ...part,
              patch: `${prior.patch}\n${part.patch}`,
              lines: [...prior.lines, ...part.lines],
            }
          : undefined;
      const next = joined ? [...(batch ?? []).slice(0, -1), joined] : [...(batch ?? []), part];
      if (batch && size(next) <= reviewBatchBytes) batches[batches.length - 1] = next;
      else if (batches.length < Math.min(maxCalls, 4)) batches.push([part]);
      else skipped = true;
    }
  }

  const gaps = new Set<ContextGap>(["batched-review"]);
  let blocked: ReviewBlocked | undefined;
  let completed = 0;
  const changes: string[] = [];
  const findings: Awaited<ReturnType<typeof review>> = [];
  // Reserve all initial batches before spending spare calls on retries.
  const queue = batches.map((files) => ({ files, retry: false }));
  let calls = queue.length;
  // Leave time for Action startup and output before the five-minute job cutoff.
  const deadline = Date.now() + 260_000;
  const requestMs = route && extendedHostedReview(route) ? 130_000 : 90_000;
  while (queue.length) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      skipped = true;
      break;
    }
    const wave = queue.splice(0, 2);
    const results = await Promise.allSettled(
      wave.map(async ({ files, retry }) => {
        const paths = new Set(files.map((file) => file.path));
        const callers = input.callers?.filter((hint) => paths.has(hint.path));
        let change: string | undefined;
        const reviewed = await review(
          { ...input, files, callers, feedback: undefined },
          engine,
          style,
          retry
            ? "Report only the highest-impact regression, if any. Keep evidence and suggestions concise."
            : "Review this batch of changed lines. Report only the highest-impact regressions.",
          (values, summary) => {
            change = summary;
            for (const gap of values) gaps.add(gap);
          },
          retry ? 1 : 2,
          Math.min(requestMs, remaining),
        );
        return { reviewed, change };
      }),
    );
    for (const [index, result] of results.entries()) {
      if (result.status === "fulfilled") {
        completed++;
        findings.push(...result.value.reviewed);
        if (result.value.change) changes.push(result.value.change);
      } else {
        warn?.(result.reason);
        const batch = wave[index];
        const error = result.reason;
        if (error instanceof ReviewBlocked) {
          blocked = error;
          gaps.add(error.kind);
        }
        if (
          batch &&
          !batch.retry &&
          calls < Math.min(maxCalls, 4) &&
          (error instanceof OutputLimitError ||
            (error instanceof Error && error.name === "TimeoutError"))
        ) {
          queue.push({ files: batch.files, retry: true });
          calls++;
        } else skipped = true;
      }
    }
  }
  if (!completed) throw blocked ?? new ReviewFailure("No bounded review batches completed.");
  if (skipped) gaps.add("missing-batch");
  return { findings, ...(changes.length ? { changes } : {}), gaps: [...gaps].sort() };
}
