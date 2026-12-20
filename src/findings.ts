import { createHash } from "node:crypto";
import { appSlug } from "./app-identity.ts";
import { concepts } from "./concepts.ts";
import {
  addedRows,
  digest,
  protectedPath,
  riskyText,
  type Snapshot,
  testPath,
  unsafeChar,
  unsafeGuidance,
} from "./core.ts";
import { shaPattern } from "./drafts/tree.ts";
import { reviewByteLimit } from "./github/review-body.ts";
import { jobPicture } from "./job-art.ts";
import { usageText } from "./knowledge/index.ts";
import type { Personality } from "./personality.ts";
import { count, details, githubAlert, noFindings, safeText } from "./presentation.ts";
import { scan } from "./security-scan.ts";

export type Finding = {
  path: string;
  line: number;
  severity: "high" | "medium" | "low";
  title: string;
  evidence: string;
  suggestion: string;
  replacement?: string;
  sourceQuote?: string;
};

const fail = (): never => {
  throw new Error("Invalid findings");
};
const gapMessages = {
  refused: "A provider declined a request.",
  permission: "A provider denied access.",
  unclassified: "A provider response could not be classified.",
  "missing-source": "HexyBot needed more source context to verify this change.",
  "missing-caller": "HexyBot could not see how the changed code is called.",
  "batched-review": "The diff was reviewed in batches with limited cross-file context.",
  "missing-batch": "Some batches were skipped or failed.",
  "truncated-diff": "The supplied diff appeared incomplete.",
} as const;
export type ContextGap = keyof typeof gapMessages;
export function contextGaps(value: unknown): ContextGap[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > Object.keys(gapMessages).length ||
    new Set(value).size !== value.length ||
    !value.every((gap) => typeof gap === "string" && Object.hasOwn(gapMessages, gap))
  )
    return fail();
  return value;
}

const unsafe = (text: string) => unsafeChar.test(text) || riskyText.test(text);
export function validateFindings(value: unknown, snapshot: Snapshot): Finding[] {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !("findings" in value)
  )
    return fail();
  const raw = (value as { findings: unknown }).findings;
  if (!Array.isArray(raw) || raw.length > 10) return fail();
  const allowed = new Map(snapshot.files.map((file) => [file.path, new Set(file.lines)]));
  const sources = new Map<string, Map<number, string>>();
  const seen = new Set<string>();
  return raw.map((item): Finding => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return fail();
    const f = item as Record<string, unknown>;
    if (
      Object.keys(f).length !== 6 + Number("replacement" in f) + Number("sourceQuote" in f) ||
      !["path", "line", "severity", "title", "evidence", "suggestion"].every((k) => k in f)
    )
      return fail();
    if (
      typeof f.path !== "string" ||
      f.path.length > 500 ||
      f.path.startsWith("/") ||
      f.path.split("/").includes("..") ||
      unsafe(f.path)
    )
      return fail();
    if (!Number.isSafeInteger(f.line) || !allowed.get(f.path)?.has(f.line as number)) return fail();
    if (!["high", "medium", "low"].includes(f.severity as string)) return fail();
    const limits = { title: 160, evidence: 600, suggestion: 400 } as const;
    for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
      const str = f[key];
      if (
        typeof str !== "string" ||
        !str.trim() ||
        str.length > limits[key] ||
        scan("finding", str).decision === "block" ||
        unsafe(str) ||
        unsafeGuidance(str)
      )
        return fail();
    }
    const replacement = f.replacement;
    if (
      "replacement" in f &&
      (typeof replacement !== "string" ||
        !replacement.trim() ||
        replacement.length > 300 ||
        scan("finding", replacement).decision === "block" ||
        unsafe(replacement) ||
        unsafeGuidance(replacement) ||
        /[`@\r\n]|~~~/.test(replacement))
    )
      return fail();
    const quote = f.sourceQuote;
    if ("sourceQuote" in f && typeof quote !== "string") return fail();
    let exactSource = false;
    if (
      typeof quote === "string" &&
      quote.length <= 600 &&
      quote.trim() &&
      !unsafe(quote.replaceAll("\t", ""))
    ) {
      let rows = sources.get(f.path);
      if (!rows) {
        const file = snapshot.files.find((entry) => entry.path === f.path);
        if (!file) return fail();
        rows = addedRows(file.patch);
        sources.set(f.path, rows);
      }
      exactSource = rows.get(f.line as number) === quote;
    }
    const duplicateKey = `${f.path}\0${f.line}\0${f.title}`;
    if (seen.has(duplicateKey)) return fail();
    seen.add(duplicateKey);
    return {
      path: f.path,
      line: f.line as number,
      severity: f.severity as Finding["severity"],
      title: f.title as string,
      evidence: f.evidence as string,
      suggestion: f.suggestion as string,
      ...(exactSource && typeof quote === "string" ? { sourceQuote: quote } : {}),
      ...(exactSource && typeof replacement === "string" && replacement !== quote
        ? { replacement }
        : {}),
    };
  });
}

export type InlineComment = { path: string; line: number; side: "RIGHT"; body: string };
export type ReviewDisplay = {
  changeSummary?: string;
  reviewer?: { label: string; lines: string[] };
  motion?: boolean;
  workflowComparison?: "pins" | "other" | "unavailable";
  style?: Personality;
  runtimeOnly?: boolean;
  footer?: string;
  insufficient?: number;
  failedReviewers?: number;
  gaps?: ContextGap[];
  github?: { repo: string; head: string; pull?: number; maxBytes?: number };
};

export const severityLabel = { high: "High", medium: "Medium", low: "Low" } as const;

// Only the publisher supplies a repository and a revision. Local reviews stay plain.
function location(f: Finding, github: ReviewDisplay["github"]) {
  const label = `${safeText(f.path)}:${f.line}`;
  if (
    !github ||
    !/^[\w ./#()-]+$/.test(f.path) ||
    f.path.split("/").some((part) => !part || part === "." || part === "..")
  )
    return label;
  const path = encodeURI(f.path).replace(/[#()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return `[${label}](https://github.com/${github.repo}/blob/${github.head}/${path}#L${f.line})`;
}

function additionsByPath(files: Snapshot["files"], walkthrough: boolean) {
  const totals = {
    Tests: { files: 0, lines: 0 },
    Docs: { files: 0, lines: 0 },
    Generated: { files: 0, lines: 0 },
    Other: { files: 0, lines: 0 },
  };
  for (const { path, lines } of files) {
    const kind = /(?:^|\/)(?:dist|generated)\/|\.generated\./i.test(path)
      ? "Generated"
      : /(?:^|\/)docs\/|\.(?:mdx?|rst)$/i.test(path)
        ? "Docs"
        : testPath.test(path)
          ? "Tests"
          : "Other";
    totals[kind].files++;
    totals[kind].lines += lines.length;
  }
  const groups = Object.entries(totals).filter(([, total]) => total.lines);
  if (groups.length < 2) return "";
  if (walkthrough)
    return details(
      "Change walkthrough",
      [
        "| Area | Files | Added lines |",
        "| --- | ---: | ---: |",
        ...groups.map(([name, total]) => `| ${name} | ${total.files} | ${total.lines} |`),
      ].join("\n"),
    );
  return [
    "Eligible additions by path",
    ...groups.map(([name, total]) => `${name} ${total.lines}`),
  ].join(" · ");
}

function reviewLinks(
  { repo, head, pull }: NonNullable<ReviewDisplay["github"]>,
  commitLabel: "PR commit" | "Reviewed commit",
) {
  const root = `https://github.com/${repo}`;
  const links = [`[${commitLabel}](${root}/commit/${head})`];
  if (pull !== undefined && Number.isSafeInteger(pull) && pull > 0)
    links.push(
      `[Files changed](${root}/pull/${pull}/files)`,
      `[Checks](${root}/pull/${pull}/checks)`,
    );
  return links.join(" · ");
}

function coverage(snapshot: Snapshot, display: ReviewDisplay, rich: boolean) {
  const files = snapshot.files.length;
  const skipped = snapshot.skipped.length;

  const gaps = display.gaps ?? [];
  const contextOnly =
    !skipped &&
    !display.insufficient &&
    !display.failedReviewers &&
    gaps.length > 0 &&
    gaps.every((g) => g === "missing-source" || g === "missing-caller");
  const partial =
    rich && !display.runtimeOnly && files
      ? contextOnly
        ? "Partial review · More context needed"
        : "Partial review"
      : undefined;
  const noteOnly = !!(
    rich &&
    skipped &&
    !gaps.length &&
    !display.insufficient &&
    !display.failedReviewers &&
    !display.runtimeOnly
  );
  const limits: string[] = [];
  const steps: string[] = [];
  const omissions: string[] = [];
  if (skipped) {
    const gh = rich && !display.runtimeOnly && display.github;
    const reasons = new Map([
      ["no text patch", "GitHub provided no text diff"],
      ["patch too large", "diff exceeds the size limit"],
      ["credential pattern", "the diff matched a credential pattern"],
      ["sensitive or unsafe text", "the content filter flagged the diff"],
      ["no added lines", "no added lines"],
      ["incomplete patch", "GitHub provided only part of the diff"],
      ["review byte limit", "review size limit reached"],
    ]);
    const remaining = snapshot.skipped.filter(({ path, reason }) => {
      const label = reasons.get(reason);
      if (
        !gh ||
        !label ||
        omissions.length >= 6 ||
        protectedPath(path) ||
        unsafeGuidance(path) ||
        !/^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,159}$/.test(path) ||
        /(?:^|\/)(?:private|confidential)(?:[./_-]|$)/i.test(path) ||
        scan("publication", path).decision !== "allow"
      )
        return true;
      const link =
        gh.pull && Number.isSafeInteger(gh.pull) && gh.pull > 0
          ? `https://github.com/${gh.repo}/pull/${gh.pull}/files#diff-${createHash("sha256").update(path).digest("hex")}`
          : `https://github.com/${gh.repo}/blob/${gh.head}/${path}`;
      omissions.push(`Skipped [\`${path}\`](${link}) — ${label}.`);
      return false;
    });
    if (!omissions.length || remaining.length) limits.push(`${count(skipped, "file")} skipped.`);
    // Only fixed template names may be shown for protected paths.
    const workflows = [
      "hexybot",
      "follow",
      "independent-review",
      "remediation",
      "issue-intake",
      "governance",
      "hosted-draft",
      "takeover",
    ]
      .map((name) => `.github/workflows/${name}.yml`)
      .filter((path) =>
        snapshot.skipped.some((item) => item.reason === "protected path" && item.path === path),
      );
    if (workflows.length)
      limits.push(
        `Skipped protected workflow${workflows.length === 1 ? "" : "s"} (${workflows.map((path) => "`" + path + "`").join(", ")}).`,
      );
    if (display.workflowComparison === "pins") {
      limits.push(
        "Compared with the base workflow. Only the HexyBot pins changed, all to the same commit ID.",
      );
      steps.push("Verify the pinned code before merging.");
    } else if (display.workflowComparison === "other") {
      steps.push("Inspect the workflow diff, including permissions and credentials.");
    } else if (display.workflowComparison === "unavailable") {
      limits.push("The base and proposed workflow could not be compared.");
    }
    for (const [reason, explanation] of [
      ["protected path", "had protected paths"],
      ["no text patch", "had no text patch"],
      ["patch too large", "exceeded the size limit"],
      ["credential pattern", "matched a credential pattern"],
      ["sensitive or unsafe text", "contained sensitive or unsafe text"],
      ["no added lines", "had no added lines"],
      ["incomplete patch", "had an incomplete patch"],
      ["review byte limit", "exceeded the remaining review budget"],
    ] as const) {
      const total = remaining.filter(
        (item) =>
          item.reason === reason && !(reason === "protected path" && workflows.includes(item.path)),
      ).length;
      if (total) limits.push(`${count(total, "file")} ${explanation}.`);
    }
    if (rich && snapshot.skipped.some(({ reason }) => reason === "credential pattern"))
      limits.push(
        "A pattern match alone does not confirm a leak. Check the diff locally with a secret scanner such as Gitleaks.",
      );
    if (!rich) steps.push("Check the skipped files separately.");
  }
  for (const gap of gaps) {
    if (contextOnly && partial) continue;
    if (gap === "missing-caller" && gaps.includes("missing-source")) continue;
    limits.push(gapMessages[gap]);
  }
  if (!steps.length && (gaps.includes("missing-source") || gaps.includes("missing-caller")))
    steps.push("Check the implementation and its callers.");
  if (gaps.includes("batched-review"))
    steps.push("Check how changes in different batches interact.");
  if (gaps.includes("missing-batch")) steps.push("Inspect the unreviewed hunks separately.");
  if (gaps.includes("truncated-diff")) steps.push("Inspect the full diff.");
  const blocked = gaps.some((g) => g === "refused" || g === "permission" || g === "unclassified");
  if (blocked || (rich && skipped && !noteOnly && files && !display.runtimeOnly))
    steps.push("Request human review of the remaining scope.");
  if (display.failedReviewers) {
    limits.push(`${count(display.failedReviewers, "reviewer")} failed.`);
    if (!blocked) steps.push("Request a fresh review for another pass.");
  }
  if (display.insufficient) {
    limits.push(
      `The available context could not verify ${count(display.insufficient, "candidate finding")}.`,
    );
    steps.push("Verify the changed behavior with a focused test.");
  }
  const lines = snapshot.files.reduce((total, file) => total + file.lines.length, 0);
  const scope = skipped ? `${files} of ${files + skipped} files` : count(files, "file");
  return {
    partial,
    noteOnly,
    incomplete: omissions.length > 0 || limits.length > 0 || steps.length > 0,
    description: `${gaps.includes("missing-batch") ? "Selected" : "Reviewed"} ${count(lines, "added line")} in ${scope}.`,
    notice:
      omissions.length || limits.length || steps.length
        ? [...omissions, limits.join(" "), steps.length && `**Next step** · ${steps.join(" ")}`]
            .filter(Boolean)
            .join("\n\n")
        : "",
  };
}

export function renderComment(
  snapshot: Snapshot,
  findings: Finding[],
  attribution?: string[],
  inline?: InlineComment[],
  history?: ReadonlyMap<string, boolean>,
  display: ReviewDisplay = {},
): string {
  // Reformat locally before publishing. Never retry a write or split a finding.
  const maxBytes = display.github?.maxBytes ?? reviewByteLimit;
  let compact = false;
  let limit = 10;
  for (;;) {
    const comments: InlineComment[] | undefined = inline ? [] : undefined;
    const review = formatReview(snapshot, findings, attribution, comments, history, {
      ...display,
      compact,
      limit,
    });
    const body = display.footer ? `${review}\n\n${display.footer}` : review;
    if (!display.github || Buffer.byteLength(body) <= maxBytes) {
      if (comments) inline?.push(...comments);
      return body;
    }
    if (compact && limit === 1) throw new Error("Review exceeds the publication limit.");
    if (compact) limit--;
    compact = true;
  }
}

function formatReview(
  snapshot: Snapshot,
  findings: Finding[],
  attribution: string[] | undefined,
  inline: InlineComment[] | undefined,
  history: ReadonlyMap<string, boolean> | undefined,
  display: ReviewDisplay & { compact: boolean; limit: number },
) {
  const { github, compact, limit } = display;
  const revision =
    github &&
    /^[a-z0-9-]+\/(?!\.{1,2}$)[a-z0-9_.-]+$/i.test(github.repo) &&
    shaPattern.test(github.head)
      ? github
      : undefined;
  const commit = revision ? `Commit \`${revision.head.slice(0, 12)}\`` : "";
  const rich = !compact && revision;
  const {
    incomplete,
    partial,
    noteOnly,
    description,
    notice: limits,
  } = coverage(snapshot, display, !!rich);
  const fold = !!(rich && limits && snapshot.files.length && !display.runtimeOnly);
  const notice = fold
    ? ""
    : limits && rich
      ? githubAlert(noteOnly ? "NOTE" : "WARNING", limits)
      : limits;
  if (!snapshot.files.length)
    return [
      "## Review skipped",
      "There were no eligible added lines to review. No model or tests ran.",
      notice,
      commit,
      rich && reviewLinks(rich, "PR commit"),
    ]
      .filter(Boolean)
      .join("\n\n");
  const combined = fold && display.changeSummary && findings.length > 0;
  const heading = display.runtimeOnly
    ? "## Runtime check only"
    : noteOnly
      ? findings.length
        ? "## HexyBot review"
        : "## No findings in the reviewed files"
      : incomplete
        ? `## ${partial ?? "Review incomplete"}`
        : rich
          ? `## ${!findings.length && display.motion !== false ? jobPicture("flutter") : "⬡"} HexyBot advisory review`
          : "## HexyBot advisory review";
  const anchors = new Set<string>();
  const key = (f: Finding) => JSON.stringify([f.path, f.line]);
  const fingerprint = (f: Finding) =>
    digest([f.title, f.severity, f.evidence, f.suggestion, f.replacement ?? null]);
  const status = (f: Finding) => history?.get(JSON.stringify([f.path, f.line, fingerprint(f)]));
  const topic = (f: Finding) => {
    const terms = concepts(f.title);
    return terms.length >= 2 ? digest(terms) : undefined;
  };
  const levels = ["high", "medium", "low"];
  // Remove exact open repeats before ranking and applying the public limit.
  const visible = findings
    .map((f, i) => ({ f, by: attribution?.[i], resolved: status(f) }))
    .filter((row) => row.resolved !== false)
    .sort((a, b) => levels.indexOf(a.f.severity) - levels.indexOf(b.f.severity));
  const repeated = findings.length - visible.length;
  const shown = visible.slice(0, limit);
  if (inline) {
    for (const { f, resolved } of shown)
      if (resolved === undefined && f.severity !== "low" && anchors.size < 3) anchors.add(key(f));
  }
  const out: string[] = [];
  if (visible.length > shown.length)
    out.push(`Showing ${shown.length} of ${visible.length} findings, highest severity first.`);
  if (repeated) {
    const update = !shown.length && !incomplete ? "**No new findings to post.** " : "";
    out.push(
      `${update}${count(repeated, "finding")} ${repeated === 1 ? "is" : "are"} already open in existing threads.`,
    );
  }

  if (display.runtimeOnly) {
    out.push(
      `I checked the proposed Node typings against the pinned runtime. I didn’t review the rest of the diff or run tests. Use \`@${appSlug} review\` to review eligible changes.`,
      commit,
      notice,
    );
  } else {
    const clean = !findings.length && !incomplete;
    if (clean) out.push(noFindings(display.style ?? "friendly"));
    out.push(
      fold
        ? ""
        : [commit, description + (clean ? "" : " Tests weren’t run.")].filter(Boolean).join(" · "),
      incomplete || compact || rich ? "" : additionsByPath(snapshot.files, false),
      notice,
    );
  }

  let expanded = false;
  let inlineRows: string[] = [];
  function flushInline() {
    if (!inlineRows.length) return;
    out.push(
      ["| Finding | Location | Discussion |", "| --- | --- | --- |", ...inlineRows].join("\n"),
    );
    inlineRows = [];
  }
  for (const { f, by, resolved } of shown) {
    const title = `${severityLabel[f.severity]} · ${safeText(f.title)}`;
    const heading = `**${title}**`;
    const icon = { high: "🔴", medium: "🟠", low: "🔵" }[f.severity];
    const label = rich ? `${icon} ${heading}` : heading;
    const where = location(f, compact ? undefined : revision);
    const entry = `${label} · ${where}`;
    const explanation = [
      `**Impact** · ${safeText(f.evidence)}`,
      `**Suggested fix** · ${safeText(f.suggestion)}`,
      ...(by ? [`Reported by ${by}`] : []),
    ];
    const subject = history && topic(f);
    if (subject && history && resolved === undefined) {
      const related = history.get(JSON.stringify([f.path, f.line, "topic", subject]));
      if (related !== undefined)
        explanation.unshift(
          related
            ? "Related resolved discussion on this line."
            : "Related open discussion on this line.",
        );
      else if (history.has(JSON.stringify([f.path, "outdated", "topic", subject])))
        explanation.unshift("Possibly related to an outdated discussion in this file.");
    }
    if (resolved)
      explanation.unshift(
        "This issue may have returned. A related thread was previously resolved.",
      );
    if (inline && resolved === undefined && f.severity !== "low" && anchors.has(key(f))) {
      const current = inline.find((c) => c.path === f.path && c.line === f.line);
      const thread = [...explanation];
      if (history) thread.push(`<!-- hexybot-finding:${fingerprint(f)} -->`);
      if (subject) thread.push(`<!-- hexybot-topic:${subject} -->`);
      const body = current
        ? current.body + "\n\n" + details(title, ...thread)
        : [
            label,
            ...thread,
            ...(f.replacement ? [`\`\`\`suggestion\n${f.replacement}\n\`\`\``] : []),
          ].join("\n\n");
      // Keep a whole finding together. Only published inline findings get markers.
      if (Buffer.byteLength(body) <= (github?.maxBytes ?? reviewByteLimit)) {
        const discussion = !rich
          ? "Inline"
          : !current && f.replacement
            ? "Inline suggestion"
            : "Inline thread";
        if (rich && shown.length > 1) inlineRows.push(`| ${label} | ${where} | ${discussion} |`);
        else out.push(`${entry} · ${discussion}`);
        if (current) current.body = body;
        else inline.push({ path: f.path, line: f.line, side: "RIGHT", body });
        continue;
      }
    }
    flushInline();
    out.push(entry);
    if (!compact && revision && expanded && f.severity !== "high" && !resolved)
      out.push(details("Evidence and suggested fix", ...explanation));
    else out.push(...explanation);
    expanded = true;
  }
  flushInline();
  if (fold && !noteOnly) out.unshift(limits);
  if (shown.length) {
    const breakdown = levels.flatMap((level) => {
      const n = visible.filter((row) => row.f.severity === level).length;
      return n ? [`${n} ${level}`] : [];
    });
    if (inline?.length) breakdown.push(count(inline.length, "inline thread"));
    if (combined && !noteOnly) breakdown.push(`**${partial ?? "Review incomplete"}**`);
    out.unshift(`**${count(visible.length, "finding")}** · ${breakdown.join(" · ")}`);
  }
  if (!combined || !shown.length) out.unshift(heading);
  if (rich) {
    if (display.changeSummary && !display.runtimeOnly) out.unshift(display.changeSummary);
    if (fold && noteOnly) out.push(githubAlert("NOTE", limits));
    out.push(reviewLinks(rich, display.runtimeOnly ? "PR commit" : "Reviewed commit"));
    if (fold)
      out.push(
        details(
          "Coverage details",
          `${commit} · ${description}`,
          ...(display.reviewer?.lines ?? []),
        ),
      );
    if (!incomplete && !display.runtimeOnly) out.push(additionsByPath(snapshot.files, true));
  }
  if (display.reviewer && !fold)
    out.push(details(display.reviewer.label, ...display.reviewer.lines));
  if (snapshot.knowledge?.usage.length) out.push(usageText(snapshot.knowledge.usage));
  return out.filter(Boolean).join("\n\n");
}
