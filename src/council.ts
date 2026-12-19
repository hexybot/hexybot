import type { Snapshot } from "./core.ts";
import { type Finding, type InlineComment, renderComment, validateFindings } from "./findings.ts";
import { requireValue as ok } from "./github/rest.ts";
import type { Personality } from "./personality.ts";
import { details } from "./presentation.ts";
import { type Profile, select } from "./profiles.ts";
import { type Engine, review } from "./review.ts";

const briefs = [
  "Compare inputs and outputs against visible contracts. Which guarantee was lost or restored elsewhere?",
  "Try a boundary, retry or partial write. Check existing guards before proposing a regression test.",
  "Trace producer and consumer compatibility through wrappers, state transitions and concurrent operations.",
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
  style?: Personality,
  advisor = false,
) {
  ok(members.length >= 2 && members.length <= briefs.length);
  if (!input.files.length) return members.map(() => []);
  const engines = members.map(worker);
  const third = advisor && engines.length === 3 ? engines.pop() : undefined;
  const votes = await Promise.all(
    engines.map((engine, i) =>
      review(
        input,
        (system, data, signal) => engine(`${system} ${briefs[i]}`, data, signal),
        style,
      ),
    ),
  );
  if (third) {
    const location = ({ path, line }: Finding) => JSON.stringify([path, line]);
    const counts = new Map<string, number>();
    for (const vote of votes)
      for (const key of new Set(vote.map(location))) counts.set(key, (counts.get(key) ?? 0) + 1);
    const disputed = new Set([...counts].filter(([, n]) => n === 1).map(([key]) => key));
    const extra = await review(
      input,
      (system, data, signal) =>
        disputed.size
          ? third(
              system +
                " Independently review only disputed locations listed in the untrusted input.",
              JSON.stringify({
                review: JSON.parse(data),
                disputed: [...disputed].map((k) => JSON.parse(k)),
              }),
              signal,
            )
          : third(system + " " + briefs[2], data, signal),
      style,
    );
    votes.push(extra.filter((f) => !disputed.size || disputed.has(location(f))));
  }
  return votes;
}

export function summarize(
  input: Snapshot,
  members: Profile[],
  votes: unknown,
  inline?: InlineComment[],
  history?: ReadonlyMap<string, boolean>,
  display?: { style?: Personality; trace?: string },
) {
  ok(Array.isArray(votes) && votes.length === members.length);
  const severity = ["high", "medium", "low"];
  const groups = new Map<string, { finding: Finding; attribution: string[] }>();
  const roster = members.map((member, i) => {
    const findings = validateFindings({ findings: votes[i] }, input);
    for (const finding of findings) {
      const key = JSON.stringify([
        finding.path,
        finding.line,
        finding.evidence,
        finding.suggestion,
        finding.replacement ?? null,
      ]);
      const group = groups.get(key) ?? { finding, attribution: [] as string[] };
      if (severity.indexOf(finding.severity) < severity.indexOf(group.finding.severity))
        group.finding = finding;
      group.attribution.push(`${member.profile} (${finding.severity})`);
      groups.set(key, group);
    }
    return `\`${member.profile}\` · ${member.provider} · \`${member.model}\` · ${input.files.length ? `${findings.length} finding${findings.length === 1 ? "" : "s"}` : "skipped"}`;
  });
  const all = [...groups.values()];
  const body = renderComment(
    input,
    all.map((g) => g.finding),
    all.map((g) => g.attribution.join(", ")),
    inline,
    history,
    display,
  );
  if (!input.files.length) return body;
  return [
    body,
    details(
      "Council and review details",
      `${members.length} perspectives · ${new Set(members.map((m) => m.model)).size} distinct model IDs`,
      ...roster,
      ...(display?.trace ? [display.trace] : []),
    ),
  ].join("\n\n");
}
