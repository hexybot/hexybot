import type { Snapshot } from "./core.ts";
import { type Finding, type InlineComment, renderComment, validateFindings } from "./findings.ts";
import { requireValue as ok } from "./github/rest.ts";
import { type Profile, select } from "./profiles.ts";
import { type Engine, review } from "./review.ts";

const briefs = [
  "Trace correctness and unexpected changes to existing behavior.",
  "Exercise boundary conditions, failures and missing regression coverage.",
  "Trace compatibility, state transitions and concurrent operations.",
];
export function council(profiles: Map<string, Profile>, names: unknown) {
  ok(
    Array.isArray(names) &&
      names.length >= 2 &&
      names.length <= briefs.length &&
      new Set(names).size === names.length &&
      !profiles.has("council"),
  );
  return names.map((name) => select(profiles, name));
}
export async function collect(
  input: Snapshot,
  members: Profile[],
  worker: (member: Profile) => Engine,
) {
  ok(members.length >= 2 && members.length <= briefs.length);
  if (!input.files.length) return members.map(() => []);
  const engines = members.map(worker);
  return Promise.all(
    engines.map((engine, i) =>
      review(input, (system, data, signal) => engine(`${system} ${briefs[i]}`, data, signal)),
    ),
  );
}

export function summarize(
  input: Snapshot,
  members: Profile[],
  votes: unknown,
  inline?: InlineComment[],
  history?: ReadonlyMap<string, boolean>,
) {
  ok(Array.isArray(votes) && votes.length === members.length);
  const severity = ["high", "medium", "low"];
  const groups = new Map<string, { finding: Finding; attribution: string[] }>();
  const roster = members.map((member, i) => {
    const findings = validateFindings({ findings: votes[i] }, input);
    for (const finding of findings) {
      const key = JSON.stringify([finding.path, finding.line, finding.title]);
      const group = groups.get(key) ?? { finding, attribution: [] as string[] };
      if (severity.indexOf(finding.severity) < severity.indexOf(group.finding.severity))
        group.finding = finding;
      group.attribution.push(`${member.profile} (${finding.severity})`);
      groups.set(key, group);
    }
    return `\`${member.profile}\` · ${member.provider} · \`${member.model}\` · ${input.files.length ? `${findings.length} finding${findings.length === 1 ? "" : "s"}` : "skipped"}`;
  });
  const ranked = [...groups.values()].sort(
    (a, b) => severity.indexOf(a.finding.severity) - severity.indexOf(b.finding.severity),
  );
  const shown = ranked.slice(0, 10);
  const body = renderComment(
    input,
    shown.map((g) => g.finding),
    shown.map((g) => g.attribution.join(", ")),
    inline,
    history,
  );
  return [
    body,
    "### Council",
    ...roster,
    ranked.length > 10 ? `Showing 10 of ${ranked.length} distinct findings.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
