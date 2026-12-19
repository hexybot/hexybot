import type { Policy } from "./index.ts";
import type { ObserveBlob } from "./local.ts";

export type Release = NonNullable<Policy["release"]>;
const marker = /\[([a-zA-Z][\w.-]{0,47}\/[a-zA-Z][\w.-]{0,47})\]/g;
const placeholder = /^(?:todo|tbd|fixme|placeholder|pending)[\s.:!?…/*_>|-]*$/i;
function unfinished(body: string) {
  return placeholder.test(body.replace(/^[\s#/;>*_!<|=-]+/, ""));
}

// A lexical check for comment markers and separate substantive code. Quoted
// examples cannot supply a link. The scanner never executes a language parser.
function codeComments(path: string, lines: string[], collect: (text: string, i: number) => void) {
  const hash =
    /\.(?:py|rb|sh|bash|ps1|exs?|ya?ml|toml|tf|tfvars|php|ini|conf|properties|graphql)$|(?:^|\/)(?:Dockerfile|Makefile)$/i.test(
      path,
    );
  const sql = /\.sql$/i.test(path);
  const lua = /\.lua$/i.test(path);
  const dash = sql || lua;
  // PostgreSQL tags are case sensitive. A dollar sign within an identifier
  // belongs to that identifier, and a parameter such as $1 is not a tag.
  const dollarQuote = /(?<![\w$\u0080-\uFFFF])\$(?:[a-zA-Z_\u0080-\uFFFF][\w\u0080-\uFFFF]*)?\$/y;
  const markup = /\.(?:html?|xml|svelte|vue)$/i.test(path);
  const slash =
    /\.(?:[cm]?[jt]sx?|go|rs|java|kt|swift|scala|php|cs|[ch](?:pp)?|tf|tfvars|vue|svelte|dart|gradle|proto)$/i.test(
      path,
    );
  const blocks = slash || sql;
  const ruby = /\.rb$/i.test(path);
  const ps = /\.ps1$/i.test(path);
  const php = /\.php$/i.test(path);
  const config = /\.(?:ini|conf|properties)$/i.test(path);
  let block: string | undefined, quote: string | undefined;
  let hasCode = false;
  for (const [i, line] of lines.entries()) {
    let code = false;
    const bounded = line.length <= 4096;
    let j = 0;
    while (j < line.length) {
      if (block) {
        const end = line.indexOf(block, j);
        if (bounded) collect(line.slice(j, end < 0 ? undefined : end), i);
        if (end < 0) break;
        j = end + block.length;
        block = undefined;
        continue;
      }
      const ch = line[j];
      if (quote) {
        if (ch === "\\" && quote[0] !== "$") {
          j += 2;
          continue;
        }
        if (line.startsWith(quote, j)) {
          j += quote.length;
          quote = undefined;
        } else j++;
        continue;
      }
      if (sql && ch === "$") {
        dollarQuote.lastIndex = j;
        const delimiter = dollarQuote.exec(line)?.[0];
        if (delimiter) {
          quote = delimiter;
          j += delimiter.length;
          continue;
        }
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        quote = line.startsWith(ch.repeat(3), j) ? ch.repeat(3) : ch;
        j += quote.length;
        continue;
      }
      if (php && line.startsWith("<?php", j)) {
        j += 5;
        continue;
      }
      if (markup && line.startsWith("<?xml", j)) {
        const end = line.indexOf("?>", j + 5);
        if (end < 0) break;
        j = end + 2;
        continue;
      }
      if (blocks && line.startsWith("/*", j)) {
        block = "*/";
        j += 2;
        continue;
      }
      if (markup && line.startsWith("<!--", j)) {
        block = "-->";
        j += 4;
        continue;
      }
      if (ps && line.startsWith("<#", j)) {
        block = "#>";
        j += 2;
        continue;
      }
      if (ruby && j === 0 && /^=begin\b/.test(line)) {
        block = "=end";
        j += 6;
        continue;
      }
      if (lua && line.startsWith("--[", j)) {
        const begin = /^--\[(=*)\[/.exec(line.slice(j));
        if (begin) {
          block = `]${begin[1]}]`;
          j += begin[0].length;
          continue;
        }
      }
      if (
        (slash && line.startsWith("//", j)) ||
        (dash && line.startsWith("--", j)) ||
        (hash && ch === "#") ||
        (config && (ch === ";" || ch === "!"))
      ) {
        if (bounded) collect(line.slice(j), i);
        break;
      }
      if (ch && /[\p{L}\p{N}]/u.test(ch)) code = true;
      j++;
    }
    if (code && bounded && !unfinished(line)) hasCode = true;
  }
  return hasCode;
}

// Collect only locations and object IDs from the same eligible blobs as the scan.
// A file can serve several projects. Each one needs its own exact marker.
export function trace(release: Release) {
  const paths = new Set(
    release.requirements.flatMap((r) => [r.document, r.design, r.implementation, r.test]),
  );
  const ids = new Set(release.requirements.map((r) => r.id));
  const before = new Map<string, string>();
  const after = new Map<string, { oid: string; markers: Map<string, number> }>();
  const base: ObserveBlob = (path, oid) => {
    if (paths.has(path)) before.set(path, oid);
  };
  const head: ObserveBlob = (path, oid, text) => {
    if (!paths.has(path)) return;
    const markers = new Map<string, number>();
    const lines = text.split("\n");
    const documentation = release.requirements.some(
      (r) => r.document === path || r.design === path,
    );
    function collect(line: string, i: number) {
      if (line.length > 4096 || !line.includes("[")) return;
      const body = line.replace(marker, "");
      if (unfinished(body) || (documentation && !/\p{L}/u.test(body))) return;
      for (const match of line.matchAll(marker)) {
        const id = match[1];
        if (!id || !ids.has(id) || markers.has(id)) continue;

        markers.set(id, i + 1);
      }
    }
    if (documentation) lines.forEach(collect);
    else if (!codeComments(path, lines, collect)) markers.clear();
    after.set(path, { oid, markers });
  };

  function report(passed: Set<string> | undefined, basePartial: boolean, provenance: boolean) {
    return release.requirements.map(
      ({ id, framework, control, document, design, implementation, test }) => {
        function link(path: string) {
          const file = after.get(path);
          const line = file?.markers.get(id);
          const prior = before.get(path);
          return {
            path,
            blob: file?.oid,
            line,
            changed: basePartial && !prior ? null : file?.oid !== prior,
            status: !file ? "unavailable" : line ? "linked" : "unlinked",
          };
        }
        const links = {
          document: link(document),
          ...(design ? { design: link(design) } : {}),
          implementation: link(implementation),
          test: link(test),
        };
        const broken = Object.values(links).some((l) => l.status !== "linked");
        const status = broken
          ? "broken-link"
          : !provenance
            ? "unverified-build"
            : !passed
              ? "unverified-test"
              : !passed.has(id)
                ? "missing-test"
                : "verified";
        const fix = broken
          ? `Restore each eligible file with [${id}] and substantive content. Check skipped files.`
          : !provenance
            ? "Verify the build provenance for this release commit."
            : status !== "verified"
              ? `Run ${id} against this build and sign the complete passing result.`
              : undefined;
        return { id, framework, control, links, status, fix };
      },
    );
  }
  return { base, head, report };
}
export type Trace = ReturnType<typeof trace>;
