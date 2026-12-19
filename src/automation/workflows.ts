import { instructionOverride, protectedPath, riskyText, unsafeChar } from "../core.ts";
import { secretPath } from "../drafts/tree.ts";
import { object, requireValue as ok } from "../github/rest.ts";

function covers(pattern: string, path: string) {
  return pattern.endsWith("/") ? path.startsWith(pattern) : pattern === path;
}
export function acceptanceCriteria(value: unknown) {
  ok(Array.isArray(value) && value.length <= 3);
  const criteria = value.map((entry) => {
    const { id, check } = object(entry);
    ok(
      Object.keys(entry).length === 2 &&
        typeof id === "string" &&
        /^[a-z][a-z0-9-]{0,47}$/.test(id),
    );
    ok(
      Array.isArray(check) &&
        check.length > 0 &&
        check.length <= 32 &&
        check.every(
          (arg) =>
            typeof arg === "string" && arg.length > 0 && arg.length <= 1024 && !arg.includes("\0"),
        ),
    );
    return { id, check: check as string[] };
  });
  ok(new Set(criteria.map(({ id }) => id)).size === criteria.length);
  return criteria;
}

export function workflowFor(value: unknown, targets: string[], scope: string[]) {
  ok(Array.isArray(value) && value.length > 0 && value.length <= 8);
  const criteria: ReturnType<typeof acceptanceCriteria> = [];
  const checks: string[][] = [],
    guidance: string[] = [],
    documents = new Set<string>();
  for (const row of value) {
    const p = object(row);
    ok(
      Object.keys(p).every((k) =>
        ["paths", "guidance", "checks", "documents", "criteria"].includes(k),
      ),
    );
    const { paths, checks: suites = [], guidance: note = "", documents: docs = [] } = p;
    ok(
      Array.isArray(paths) &&
        paths.length &&
        paths.length <= 12 &&
        paths.every(
          (x) =>
            typeof x === "string" &&
            /^[\w-][\w./-]*$/.test(x) &&
            !protectedPath(x.replace(/\/$/, "")),
        ),
    );
    ok(
      typeof note === "string" &&
        note.length <= 600 &&
        !unsafeChar.test(note) &&
        !instructionOverride(note) &&
        !riskyText.test(note) &&
        !/https?:/i.test(note),
    );
    ok(
      Array.isArray(suites) &&
        suites.length <= 3 &&
        suites.every(
          (s) =>
            Array.isArray(s) &&
            s.length &&
            s.length <= 32 &&
            s.every(
              (a) => typeof a === "string" && a.length && a.length <= 1024 && !a.includes("\0"),
            ),
        ),
    );
    ok(
      Array.isArray(docs) &&
        docs.length <= 4 &&
        docs.every(
          (d) =>
            typeof d === "string" &&
            d.endsWith(".md") &&
            !protectedPath(d) &&
            !secretPath(d) &&
            scope.some((x) => covers(x, d)),
        ),
    );
    const requirements = acceptanceCriteria(p.criteria ?? []);
    if (!targets.some((t) => paths.some((x) => covers(x, t)))) continue;
    checks.push(...suites);
    criteria.push(...requirements);
    if (note) guidance.push(note);
    for (const d of docs) documents.add(d);
  }
  ok(checks.length <= 3 && documents.size <= 4);
  return {
    checks,
    guidance,
    documents: [...documents],
    ...(criteria.length ? { criteria: acceptanceCriteria(criteria) } : {}),
  };
}
