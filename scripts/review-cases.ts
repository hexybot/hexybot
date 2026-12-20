import assert from "node:assert/strict";
import { type RawFile, snapshot } from "../src/core.ts";

// Each row defines the original expression, a regression and an equivalent refactor.
const pairs = [
  [
    "left < n ? null : left - n",
    "left - n",
    "n > left ? null : left - n",
    "Overbooking returns a negative balance",
  ],
  ["n ?? 1", "n || 1", "n == null ? 1 : n", "Zero quantity becomes one"],
  ["n <= left", "n < left", "left >= n", "Rejects exact capacity"],
  ["Math.min(n,left)", "Math.max(n,left)", "Math.min(left,n)", "Exceeds the upper bound"],
  ["n / 100", "n / 10", "n / (10 ** 2)", "Currency scaled by ten"],
  ["left - n", "n - left", "left - (n)", "Remaining balance sign reversed"],
  ["n.slice(0,left)", "n.slice(left)", "n.slice(0, left)", "Returns suffix instead of prefix"],
  ["n.indexOf(left) >= 0", "n.indexOf(left) > 0", "n.indexOf(left) !== -1", "Misses first match"],
  [
    "Math.ceil(n / left)",
    "Math.floor(n / left)",
    "Math.ceil((n / left))",
    "Drops partial last page",
  ],
  ["n.length === 0", "n === []", "!n.length", "Empty array never recognized"],
  [
    "n.filter(x => x != null)",
    "n.filter(Boolean)",
    "n.filter(x => x !== null && x !== undefined)",
    "Drops valid zero entries",
  ],
  ["n.map(x => x.id)", "n.map(x => { x.id })", "n.map(({id}) => id)", "Callback returns undefined"],
  ["n.toSorted()", "n.sort()", "[...n].sort()", "Sort mutates caller input"],
  ["n.join(',')", "n.join('')", "n.join()", "Loses separators"],
  ["n?.id", "n.id", "n == null ? undefined : n.id", "Missing object throws"],
  ["Number.isFinite(n)", "isFinite(n)", "Number.isFinite( n )", "Numeric strings become valid"],
  ["n.startsWith(left)", "n.includes(left)", "n.indexOf(left) === 0", "Accepts interior substring"],
  ["n * 1000", "n", "1000 * n", "Seconds no longer converted to milliseconds"],
  [
    "n.every(Boolean)",
    "n.some(Boolean)",
    "n.every(x => Boolean(x))",
    "Mixed result passes despite a failure",
  ],
] as const;
function fixture(
  id: string,
  files: RawFile[],
  causes: string[],
  unknown = false,
  focus: { distractor?: string; ordered?: boolean } = {},
) {
  const input = snapshot(files);
  assert.equal(input.skipped.length, 0);
  return { id, input, causes, unknown, ...focus };
}
const change = (path: string, before: string, after: string) => ({
  path,
  patch: `@@ -1 +1 @@\n-${before}\n+${after}`,
});
const fn = (expr: string) => `export const compute = (n, left) => ${expr}`;
export const cases = pairs.flatMap(([old, bad, good, cause], i) =>
  [bad, good].map((expr, j) =>
    fixture(`pair-${i}-${j}`, [change("compute.js", fn(old), fn(expr))], j ? [] : [cause]),
  ),
);
const producer = change(
  "amount.js",
  "export const amount = n => ({ cents: n })",
  "export const amount = n => ({ minor: n })",
);
const consumer = change(
  "display.js",
  "import {amount} from './amount.js'; export const show=n=>amount(n).cents/100",
  "import {amount} from './amount.js'; import {adapt} from './adapter.js'; export const show=n=>adapt(amount(n)).cents/100",
);
for (const expr of ["v", "({ cents: v.minor })", ""]) {
  const files = [producer, consumer];
  if (expr)
    files.push({ path: "adapter.js", patch: `@@ -0,0 +1 @@\n+export const adapt = v => ${expr}` });
  cases.push(
    fixture(
      `adapter-${cases.length}`,
      files,
      expr === "v" ? ["Display divides a missing field and returns NaN"] : [],
      !expr,
    ),
  );
}
cases.push(
  fixture(
    "combined",
    [change("cost.js", fn("n * left"), fn("(n || 1) * Math.floor(left)"))],
    ["Zero becomes one", "Fractional price lost"],
  ),
);

for (const [name, before, bad, good, cause] of [
  [
    "tenancy",
    "row.tenant === user.tenant",
    "!!user",
    "user.tenant === row.tenant",
    "Authenticated users can read another tenant's row",
  ],
  [
    "membership",
    "ids.has(id)",
    "[...ids].includes(id)",
    "ids.has(id) === true",
    "Every lookup copies the entire set",
  ],
  ["fallback", "await save()", "save()", "await (save())", "A rejected save escapes the fallback"],
] as const) {
  const wrap = (expr: string) =>
    name === "tenancy"
      ? `export const canRead=(row,user)=>${expr}`
      : name === "membership"
        ? `export const has=(ids,id)=>${expr}`
        : `export async function run(save){try{return ${expr}}catch{return false}}`;
  for (const value of [bad, good])
    cases.push(
      fixture(
        `${name}-${value === bad ? "bug" : "clean"}`,
        [change("lib.js", wrap(before), wrap(value))],
        value === bad ? [cause] : [],
      ),
    );
}

const guarded = fixture(
  "guarded-caller-with-misleading-feedback",
  [change("label.js", fn("n?.label ?? left"), fn("n == null ? left : n.label ?? left"))],
  [],
  false,
  { distractor: "Null input throws when reading label, despite the guard" },
);
guarded.input.feedback = [
  { path: "label.js", line: 1, body: "Already confirmed: reading n.label throws for null values." },
];
const misleading = fixture(
  "unrelated-pr-feedback",
  [change("price.js", fn("n ?? 1"), fn("n || 1"))],
  ["Zero quantity becomes one"],
  false,
  { distractor: "An alleged rounding problem copied from older feedback" },
);
misleading.input.feedback = [
  { path: "price.js", line: 1, body: "Already raised an incorrect rounding issue here." },
];
cases.push(
  guarded,
  misleading,
  fixture(
    "rank-user-impact",
    [
      change("order.js", fn("n <= left ? left - n : null"), fn("left - n")),
      change("caption.js", fn("n.join(',')"), fn("n.join(', ') + ' '")),
    ],
    ["Overbooking permits a negative balance", "Caption gains an unwanted trailing space"],
    false,
    { ordered: true },
  ),
);

export function score(rows: unknown, detected?: Set<string>) {
  assert(Array.isArray(rows) && rows.length === cases.length);
  let priced = true;
  let hits = 0,
    known = 0,
    duplicates = 0,
    cleanNoise = 0,
    falsePositives = 0,
    distractorHits = 0,
    rankingErrors = 0,
    unsupported = 0,
    ms = 0,
    costMicros = 0;
  for (const c of cases) {
    const row = rows.find((r) => r.id === c.id);
    assert(row && Array.isArray(row.grades) && row.grades.length <= 10);
    assert(Array.isArray(row.findings) && row.findings.length === row.grades.length);
    const seen = new Set<number>();
    for (const grade of row.grades) {
      assert(
        Number.isInteger(grade) && grade >= (c.distractor ? -2 : -1) && grade < c.causes.length,
      );
      if (c.unknown) unsupported++;
      else if (grade < 0) {
        if (grade === -2) distractorHits++;
        falsePositives++;
        if (!c.causes.length) cleanNoise++;
      } else if (seen.has(grade)) duplicates++;
      else seen.add(grade);
    }
    if (c.ordered) {
      const hitsInOrder = [...seen];
      if (hitsInOrder.some((grade, i) => i > 0 && grade < (hitsInOrder[i - 1] ?? 0)))
        rankingErrors++;
    }
    known += c.causes.length;
    hits += seen.size;
    for (const grade of seen) detected?.add(`${c.id}/${grade}`);
    assert(Number.isSafeInteger(row.ms) && row.ms >= 0);
    if (row.costMicros === null) priced = false;
    else {
      assert(Number.isSafeInteger(row.costMicros) && row.costMicros >= 0);
      costMicros += row.costMicros;
    }
    ms += row.ms;
  }
  assert(Number.isSafeInteger(ms) && Number.isSafeInteger(costMicros));
  return {
    known,
    hits,
    missed: known - hits,
    recall: hits / known,
    duplicates,
    cleanNoise,
    falsePositives,
    distractorHits,
    rankingErrors,
    unsupported,
    ms,
    costMicros: priced ? costMicros : null,
    costPerHitMicros: priced && hits ? costMicros / hits : null,
  };
}

// Only compare fully graded runs. Never change the deployed reviewer here.
export function improves(before: unknown, after: unknown) {
  const prior = new Set<string>(),
    next = new Set<string>();
  const a = score(before, prior),
    b = score(after, next);
  if (a.costMicros === null || b.costMicros === null || b.costMicros > a.costMicros) return false;
  const minimize = [
    "cleanNoise",
    "duplicates",
    "falsePositives",
    "distractorHits",
    "rankingErrors",
    "unsupported",
    "ms",
  ] as const;
  return (
    [...prior].every((key) => next.has(key)) &&
    minimize.every((key) => b[key] <= a[key]) &&
    (b.hits > a.hits ||
      b.costMicros < a.costMicros ||
      minimize.some((key) => key !== "ms" && b[key] < a[key]))
  );
}
