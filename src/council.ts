import type { Snapshot } from "./core.ts";
import {
  type ContextGap,
  type Finding,
  type InlineComment,
  type ReviewDisplay,
  renderComment,
  validateFindings,
} from "./findings.ts";
import { requireValue as ok } from "./github/rest.ts";
import type { Personality } from "./personality.ts";
import { specialist } from "./perspectives.ts";
import { type Profile, select } from "./profiles.ts";
import { type Engine, ReviewFailure, review } from "./review.ts";
import { ReviewBlocked } from "./review-errors.ts";
export function council(profiles: Map<string, Profile>, names: unknown) {
  ok(
    Array.isArray(names) &&
      names.length >= 2 &&
      names.length <= 3 &&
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
  reportGaps?: (gaps: ContextGap[], summary?: string) => void,
  failed?: (index: number, error: unknown) => void,
) {
  ok(members.length >= 2 && members.length <= 3);
  if (!input.files.length) return members.map(() => []);
  const third = advisor && members.length === 3 ? members[2] : undefined;
  const reviewers = third ? members.slice(0, 2) : members;
  const gaps = new Set<ContextGap>();
  const summaries: string[] = [];
  const recordGaps = (i: number) => (values: ContextGap[], summary?: string) => {
    if (summary) summaries[i] = summary;
    for (const gap of values) gaps.add(gap);
  };
  let blocked: ReviewBlocked | undefined;
  async function attempt(index: number, run: () => Promise<Finding[]>) {
    try {
      return await run();
    } catch (error) {
      if (!failed) throw error;
      if (error instanceof ReviewBlocked) blocked = error;
      failed(index, error);
      return null;
    }
  }
  const votes = await Promise.all(
    reviewers.map((member, i) =>
      attempt(i, () =>
        review(input, worker(member), style, specialist(i, reviewers.length), recordGaps(i)),
      ),
    ),
  );
  reportGaps?.([...gaps], summaries.find(Boolean));
  if (blocked && votes.every((v) => v === null)) throw blocked;
  if (third && blocked) return [...votes, null];
  if (third) {
    const location = ({ path, line }: Finding) => JSON.stringify([path, line]);
    const counts = new Map<string, number>();
    for (const vote of votes)
      for (const key of new Set((vote ?? []).map(location)))
        counts.set(key, (counts.get(key) ?? 0) + 1);
    const disputed = new Set([...counts].filter(([, n]) => n === 1).map(([key]) => key));
    if (!disputed.size && !gaps.size && votes.every((vote) => vote !== null))
      return [...votes, null];
    const extra = await attempt(2, () => {
      const advise = worker(third);
      return review(
        input,
        (system, data, signal) =>
          disputed.size
            ? advise(
                system +
                  " Independently review only disputed locations listed in the untrusted input.",
                JSON.stringify({
                  review: JSON.parse(data),
                  disputed: [...disputed].map((k) => JSON.parse(k)),
                }),
                signal,
              )
            : advise(system, data, signal),
        style,
        disputed.size ? undefined : specialist(2, members.length),
        (values) => reportGaps?.(values),
      );
    });
    votes.push(extra?.filter((f) => !disputed.size || disputed.has(location(f))) ?? null);
  }
  if (votes.every((vote) => vote === null))
    throw blocked ?? new ReviewFailure("All council reviewers failed.");
  return votes;
}

export function summarize(
  input: Snapshot,
  members: Profile[],
  votes: unknown,
  inline?: InlineComment[],
  history?: ReadonlyMap<string, boolean>,
  display?: ReviewDisplay & { trace?: string },
) {
  ok(Array.isArray(votes) && votes.length === members.length);
  const severity = ["high", "medium", "low"];
  const groups = new Map<string, { finding: Finding; attribution: string[] }>();
  const active = members.filter((_, i) => votes[i] !== null);
  const roster = members.map((member, i) => {
    if (votes[i] === null) return `\`${member.profile}\` · skipped`;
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
  return renderComment(
    input,
    all.map((g) => g.finding),
    all.map((g) => g.attribution.join(", ")),
    inline,
    history,
    {
      ...display,
      reviewer: {
        label: "Council and review details",
        lines: [
          `${active.length} perspectives · ${new Set(active.map((m) => m.model)).size} distinct model IDs`,
          ...roster,
          ...(display?.trace ? [display.trace] : []),
        ],
      },
    },
  );
}
