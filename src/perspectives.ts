import type { Snapshot } from "./core.ts";

const behavior =
  "Audit removed behavior. Compare old and new paths for lost validation, fallback or cleanup. Check whether another guard restores the guarantee.";
const compatibility =
  "Trace producer and consumer together through wrappers. Check arguments, return shape and error propagation against visible caller updates.";
const runtime =
  "Check runtime semantics in the changed language, especially coercion, nulls, missing awaits, exceptions and concurrent state transitions.";
const access =
  "Check authorization and tenant boundaries on success and failure paths. Identify the affected principal and operation.";
const efficiency =
  "Check resource growth under a realistic workload, including repeated reads in loops and unbounded retention. Skip micro-optimizations.";
const correctness =
  "Exercise boundary inputs, retries and partial writes. Trace checkpoint recovery after an interrupted write. Check for duplicate effects and lost results. Identify a regression test that would fail.";
export const perspectives = { behavior, compatibility, runtime, access, efficiency, correctness };
const scopes = Object.values(perspectives);
export function specialist(index: number, count: number) {
  return scopes.filter((_, i) => i % count === index).join(" ");
}

export function priorities(input: Snapshot) {
  const removed: number[] = [];
  const sensitive: number[] = [];
  for (const [index, file] of input.files.entries()) {
    if (/^-./m.test(file.patch)) removed.push(index);
    if (
      /\b(?:authorize|permission|tenant|role|session|owner|access|admin)\b/i.test(
        file.path + "\n" + file.patch,
      )
    )
      sensitive.push(index);
  }
  const focus = ["Inspect every file."];
  if (sensitive.length || removed.length) focus.push("Start with these zero-based file indices.");
  if (sensitive.length)
    focus.push("Access checks " + sensitive.slice(0, 8).join(",") + ".", access);
  if (removed.length) focus.push("Replacements " + removed.slice(0, 8).join(",") + ".", behavior);
  if (input.files.length > 1 || input.callers?.length) focus.push(compatibility);
  focus.push(runtime, efficiency, correctness);
  return focus.join(" ");
}
export const sweep =
  "Before answering, revisit uncovered hunks for a missed failure. Before claiming an invalid combination is accepted, trace earlier constraints and give a reachable input. Discard claims contradicted by visible guards or dependent changes, and omit claims requiring unseen facts.";
