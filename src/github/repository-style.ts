// Repository text can select a format. It cannot supply claims, instructions, or
// any part of a command. Keep both template and history extraction closed.
export type Kind = "feat" | "fix" | "docs" | "test" | "chore" | "refactor";
type Surface = "commit" | "pull" | "issue";
type Title = "plain" | "conventional" | "bracketed" | "lowercase";
export type Files = Map<string, string>;
export type Recent = (surface: Surface) => Promise<unknown>;
type Section = {
  heading: string;
  checklist?: boolean;
  role: "summary" | "changes" | "verification" | "review" | "risk" | "related" | "field";
};
export type Layout = Section[];
const labels: Record<Section["role"], RegExp> = {
  summary:
    /^(?:summary|overview|description|problem(?: statement)?|context|background|motivation|why|what and why|what are you trying to get done|bug report|feature request|proposed solution|request|goal|what does this (?:pr|pull request) do)$/i,
  changes:
    /^(?:what|what changed|changes(?: made)?|proposed changes|implementation(?: details)?|solution|how|change summary|what's changed)$/i,
  verification:
    /^(?:test(?:s|ing)?(?: plan| strategy)?|verification|validation|how to test|how was this tested|how did you test this|checks(?: run)?|tests and checks)$/i,
  review: /^(?:checklist|review(?:er)?(?: checklist| notes)?|pr checklist|next steps)$/i,
  risk: /^(?:impact|risks?|rollback(?: plan)?|impact and rollback|risks? and rollback|breaking changes|risk and impact)$/i,
  related: /^(?:(?:related|linked) (?:issues?|tickets?)|issues?|references|links)$/i,
  field:
    /^(?:acceptance criteria|requirements|steps to reproduce|reproduction(?: steps)?|smallest reproduction|expected(?: and actual)? behavio[u]r|actual behavio[u]r|environment|additional (?:information|context)|screenshots?|version|alternatives|what would success look like|permissions, privacy or cost constraints|what happened|expected result|actual result|scope|non-goals|out of scope|tasks)$/i,
};

export function layout(markdown: string): Layout {
  const out: Layout = [];
  const text = markdown.slice(0, 32768).replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  let fence = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(?:```|~~~)/.test(line)) {
      if (!fence) fence = line.slice(0, 3);
      else if (line.startsWith(fence)) fence = "";
      continue;
    }
    if (fence) continue;
    const prior = out.at(-1);
    if (prior?.role === "review" && /^[-*] \[[ xX]\] /.test(line)) prior.checklist = true;
    if (line.length > 96) continue;
    const match = /^(?:#{1,6} +(.+?)|\*\*(.+?)\*\*):?$/.exec(line);
    const key = (match?.[1] ?? match?.[2])?.replace(/[?:]$/, "");
    if (!key) continue;
    const role = (Object.keys(labels) as Section["role"][]).find((r) => labels[r].test(key));
    if (role && !out.some((s) => s.heading === line)) out.push({ role, heading: line });
    if (out.length === 12) break;
  }
  return out;
}
export function changeKind(title: string | undefined): Kind {
  const text = title?.trim() ?? "";
  if (/^(?:\[bug\]|fix\b|bug\b|repair\b|resolve\b)/i.test(text)) return "fix";
  if (
    /^(?:\[(?:feature|enhancement)\]|feat\b|add\b|introduce\b|support\b|expose\b|enable\b)/i.test(
      text,
    )
  )
    return "feat";
  if (/^refactor\b/i.test(text)) return "refactor";
  if (/^docs?\b|^document\b/i.test(text)) return "docs";
  if (/^tests?\b/i.test(text)) return "test";
  return "chore";
}
const bracket = {
  feat: "Feature",
  fix: "Bug",
  docs: "Docs",
  test: "Test",
  chore: "Task",
  refactor: "Refactor",
};
export function styledTitle(subject: string, kind: Kind, style?: Title) {
  const lower = subject.replace(/^[A-Z](?![A-Z])/, (c) => c.toLowerCase());
  if (style === "conventional") return `${kind}: ${lower}`;
  if (style === "bracketed") return `[${bracket[kind]}] ${subject}`;
  return style === "lowercase" ? lower : subject;
}
export function isDraftMessage(value: unknown, marker: string) {
  if (value === marker) return true;
  if (typeof value !== "string") return false;
  const [title, receipt, ...extra] = value.split("\n\n");
  return (
    receipt === marker &&
    !extra.length &&
    !!title &&
    /^(?:(?:feat|fix|docs|test|chore|refactor): |\[(?:Feature|Bug|Docs|Test|Task|Refactor)\] )?(?:[Aa]dd|[Rr]emove|[Uu]pdate) [\w./-]{1,240}(?: and \d+ more files?)?$/.test(
      title,
    )
  );
}

export function normalized(files: Files) {
  return new Map(Array.from(files, ([path, text]) => [path.toLowerCase(), text.slice(0, 32768)]));
}
function guide(files: Files) {
  return [
    ".github/contributing.md",
    "contributing.md",
    "docs/contributing.md",
    "agents.md",
    ".github/copilot-instructions.md",
  ]
    .map((path) => files.get(path) ?? "")
    .join("\n");
}
export function template(files: Files, surface: "pull" | "issue", kind: Kind) {
  const name = surface === "pull" ? "pull_request_template" : "issue_template";
  const pattern = new RegExp(`^(?:\\.github/|docs/)?${name}/[\\w.-]+\\.(?:md|ya?ml)$`);
  const entries = [...files].filter(
    ([path]) =>
      pattern.test(path) && !path.endsWith("/config.yml") && !path.endsWith("/config.yaml"),
  );
  const specific = entries.filter(([path]) => {
    const file = path.split("/").at(-1)?.split(".")[0] ?? "";
    const type = /(?:^|[-_])(?:bug|fix|bugfix)(?:$|[-_])/.test(file)
      ? "fix"
      : /(?:^|[-_])(?:feature|feat|enhancement)(?:$|[-_])/.test(file)
        ? "feat"
        : file;
    return type === kind;
  });
  if (specific.length === 1) return specific[0];
  for (const dir of [".github/", "", "docs/"]) {
    const path = `${dir}${name}.md`;
    const text = files.get(path);
    if (text) return [path, text] as const;
  }
  if (
    entries.length === 1 &&
    !/\/(?:bug|fix|feature|enhancement|docs|test)(?:[-_.])/.test(entries[0]?.[0] ?? "")
  )
    return entries[0];
}
function titleStyle(title: string): Title {
  if (
    /^(?:feat|fix|docs|test|perf|refactor|chore|ci|build|style|revert)(?:\([^)]+\))?!?: +/i.test(
      title,
    )
  )
    return "conventional";
  if (/^\[(?:bug|feature|task|test|docs|refactor|enhancement)\] /i.test(title)) return "bracketed";
  return /^[a-z]/.test(title) ? "lowercase" : "plain";
}
function explicit(files: Files, surface: Surface, instructions: string): Title | undefined {
  const config = files.get(".github/hexybot-style.json");
  if (config) {
    try {
      const rule = JSON.parse(config)?.[surface];
      if (["conventional", "plain", "bracketed", "lowercase"].includes(rule)) return rule;
    } catch {
      /* Unrecognized configuration contributes no style. */
    }
  }
  if (surface === "commit") {
    for (const [path, text] of files) {
      let lint = "";
      if (/^(?:\.commitlintrc(?:\.\w+)?|commitlint\.config\.\w+)$/.test(path)) lint = text;
      if (path === "package.json") {
        try {
          lint = JSON.stringify(JSON.parse(text)?.commitlint?.extends ?? "");
        } catch {
          continue;
        }
      }
      if (/@commitlint\/config-(?:conventional|angular)\b/.test(lint)) return "conventional";
      if (
        /^(?:\.github\/)?(?:\.gitmessage(?:\.txt)?|commit_template(?:\.md|\.txt)?)$/.test(path) &&
        /(?:<type>|feat|fix)(?:\(.+?\))?: /i.test(text)
      )
        return "conventional";
    }
  }
  const target =
    surface === "commit"
      ? /\bcommits?(?: messages?)?\b/i
      : surface === "pull"
        ? /\b(?:pr|pull request)s?(?: titles?)?\b/i
        : /\bissues?(?: titles?)?\b/i;
  for (const line of `${instructions}\n${guide(files)}`.split(/[.\n]/)) {
    if (!target.test(line)) continue;
    if (
      surface === "commit" &&
      /\bconventional commits?\b/i.test(line) &&
      !/\b(?:git )?commits?\b/i.test(line.replace(/conventional commits?/gi, "")) &&
      /\b(?:pr|pull request|issue)s?\b/i.test(line)
    )
      continue;
    if (
      /\b(?:no|avoid|optional|not|plain)\b/i.test(line) &&
      /conventional|prefix|plain/i.test(line)
    )
      return "plain";
    if (/conventional commits?|(?:feat|fix|<type>)(?:\([-\w<>]+\))?:|type\(scope\):/i.test(line))
      return "conventional";
    if (/\[(?:feature|bug|task)\]/i.test(line)) return "bracketed";
    if (/lowercase/i.test(line)) return "lowercase";
    if (/imperative|sentence case/i.test(line)) return "plain";
  }
}

function majority<T>(values: T[]) {
  const counts = new Map<string, number>();
  for (const value of values) {
    const key = JSON.stringify(value);
    const n = (counts.get(key) ?? 0) + 1;
    if (n >= 2 && 2 * n > values.length) return value;
    counts.set(key, n);
  }
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
export async function resolveStyle(
  files: Files,
  surface: Surface,
  recent: Recent,
  sections?: Layout,
  preset?: Title,
  instructions = "",
) {
  const title = preset ?? explicit(files, surface, instructions);
  if (!sections && surface !== "commit") {
    const heading =
      surface === "pull"
        ? /^(?:#{1,6} )?(?:PR|pull request)(?: body)? (?:template|layout|format):?\s*$/im
        : /^(?:#{1,6} )?issue(?: body)? (?:template|layout|format):?\s*$/im;
    const example = guide(files)
      .split(heading)[1]
      ?.split(/\n(?=##? )/)[0];
    const fields = layout(example ?? "");
    if (fields.length) sections = fields;
  }
  if (title && (surface === "commit" || sections)) return { title, sections };
  const rows = await recent(surface);
  const titles: Title[] = [],
    layouts: Layout[] = [];
  if (Array.isArray(rows))
    for (const raw of rows.slice(0, 12)) {
      const row = record(raw),
        author = record(surface === "commit" ? row.author : row.user);
      if (
        author.type === "Bot" ||
        (typeof author.login === "string" && author.login.endsWith("[bot]")) ||
        row.pull_request
      )
        continue;
      const text = surface === "commit" ? record(row.commit).message : row.title;
      if (
        typeof text !== "string" ||
        !text.trim() ||
        /(?:^|\n)HexyBot (?:draft|follow-up) /i.test(text)
      )
        continue;
      if (
        surface === "commit" &&
        (/^(?:Merge |Revert )/.test(text) || (Array.isArray(row.parents) && row.parents.length > 1))
      )
        continue;
      titles.push(titleStyle(text.split("\n", 1)[0] ?? ""));
      if (surface !== "commit" && typeof row.body === "string" && row.body.trim())
        layouts.push(layout(row.body));
    }
  return { title: title ?? majority(titles), sections: sections ?? majority(layouts) };
}
export type DraftFormat = {
  commit?: Title;
  title?: Title;
  sections?: Layout;
  refs?: boolean;
};

export async function draftFormat(
  input: Files,
  recent: Recent,
  kind: Kind,
  update = false,
): Promise<DraftFormat> {
  const files = normalized(input);
  const commit = await resolveStyle(files, "commit", recent);
  if (update) return { commit: commit.title };
  const instructions = template(files, "pull", kind)?.[1] ?? "";
  const sections = layout(instructions);
  const pull = await resolveStyle(
    files,
    "pull",
    recent,
    sections.length ? sections : undefined,
    undefined,
    instructions,
  );
  return { commit: commit.title, ...pull, refs: /\bRefs #\d+/i.test(guide(files)) };
}
