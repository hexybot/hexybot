import { parse } from "yaml";
import {
  changeKind,
  type Files,
  layout,
  normalized,
  type Recent,
  resolveStyle,
  styledTitle,
  template,
} from "../github/repository-style.ts";
import { object, type Rest } from "../github/rest.ts";

type Issue = { title: string; body: string };

function form(path: string, source: string) {
  const markdown = path.endsWith(".md");
  const front = markdown ? /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source) : null;
  const text = markdown ? source.slice(front?.[0].length ?? 0) : "";
  try {
    const doc = parse(markdown ? (front?.[1] ?? "{}") : source, {
      maxAliasCount: 0,
      logLevel: "silent",
    });
    const title = typeof doc?.title === "string" ? doc.title.trim() : "";
    const prefix =
      /^(?:\[(?:bug|feature|enhancement|request|task|docs|test|refactor)\]|(?:bug|feat|fix|feature|task|docs|test|chore|refactor):)$/i.test(
        title,
      )
        ? title
        : "";
    const headings: string[] = [];
    if (!markdown && Array.isArray(doc?.body))
      for (const field of doc.body) {
        const label = field?.attributes?.label;
        if (
          ["input", "textarea", "dropdown", "checkboxes"].includes(field?.type) &&
          typeof label === "string" &&
          !/[\r\n]/.test(label)
        )
          headings.push(`### ${label}`);
      }
    return { prefix, sections: layout(markdown ? text : headings.join("\n")) };
  } catch {
    return { prefix: "", sections: layout(text) };
  }
}

export async function issueText(input: Issue, source: Files, recent: Recent): Promise<Issue> {
  const files = normalized(source);
  const kind = changeKind(input.title);
  const entry = template(files, "issue", kind);
  const { prefix, sections } = entry ? form(entry[0], entry[1]) : { prefix: "", sections: [] };
  const titled = /^(?:\[[^\]\r\n]{1,40}\]|[\w-]+(?:\([\w/-]+\))?:)\s*/.test(input.title);
  const structured = /^(?:#{1,6} |\*\*[^*]+\*\*|```|~~~|[-*] \[[ x]\])/m.test(input.body);
  const style = await resolveStyle(
    files,
    "issue",
    recent,
    structured ? [] : sections.length ? sections : undefined,
    prefix || titled ? "plain" : undefined,
    entry?.[0].endsWith(".md") ? entry[1] : "",
  );
  const title = titled
    ? input.title
    : prefix
      ? `${prefix} ${input.title}`
      : styledTitle(input.title, kind, style.title);
  const selected = style.sections ?? layout("## Summary");
  if (!selected.length) return { title, body: input.body };
  const main = selected.find((section) => section.role === "summary" || section.role === "changes");
  const parts = selected.map(
    (section) => `${section.heading}\n\n${section === main ? input.body : "_No response_"}`,
  );
  if (!main) parts.unshift(input.body);
  return { title, body: parts.join("\n\n") };
}

// Read only the destination repository with its own reader. The approval below
// covers the final title and body even when optional style reads are unavailable.
export async function prerequisiteText(input: Issue, repo: string, branch: unknown, api: Rest) {
  const files: Files = new Map();
  const get = async (path: string) => (await api.json(repo + path)).data;
  if (
    typeof branch === "string" &&
    /^[\w.-]+(?:\/[\w.-]+)*$/.test(branch) &&
    !branch.includes("..")
  ) {
    try {
      const tree = object(await get(`/git/trees/${encodeURIComponent(branch)}?recursive=1`));
      const index: Files = new Map();
      if (tree.truncated === false && Array.isArray(tree.tree))
        for (const raw of tree.tree) {
          const { path, type, sha, mode, size } = object(raw);
          if (
            type !== "blob" ||
            !(mode === "100644" || mode === "100755") ||
            typeof size !== "number" ||
            size < 0 ||
            size > 32768 ||
            typeof sha !== "string" ||
            !/^[a-f0-9]{40}$/.test(sha) ||
            typeof path !== "string" ||
            !/^(?:(?:\.github\/|docs\/)?(?:issue_template(?:\.md|\/[\w.-]+\.(?:md|ya?ml))|contributing\.md)|agents\.md|\.github\/(?:hexybot-style\.json|copilot-instructions\.md))$/i.test(
              path,
            )
          )
            continue;
          index.set(path.toLowerCase(), sha);
        }
      const chosen = template(index, "issue", changeKind(input.title))?.[0];
      for (const [path, sha] of index) {
        if (path.includes("issue_template") && path !== chosen) continue;
        const blob = object(await get(`/git/blobs/${sha}`));
        if (
          blob.sha === sha &&
          blob.encoding === "base64" &&
          typeof blob.content === "string" &&
          blob.content.length <= 48000
        )
          files.set(path, Buffer.from(blob.content, "base64").toString("utf8"));
      }
    } catch {
      /* Fall back to examples when the reader lacks Contents access. */
    }
  }
  return issueText(input, files, async () => {
    try {
      return await get("/issues?state=all&per_page=12");
    } catch {
      return [];
    }
  });
}
