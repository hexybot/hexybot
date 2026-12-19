import type { Policy } from "./index.ts";
import type { ObserveBlob } from "./local.ts";

export type Release = NonNullable<Policy["release"]>;
const marker = /\[([a-zA-Z][\w.-]{0,47}\/[a-zA-Z][\w.-]{0,47})\]/g;
const placeholder = /^(?:todo|tbd|fixme|placeholder|pending)[\s.:!?…/*_>|-]*$/i;
function unfinished(body: string) {
  return placeholder.test(body.replace(/^[\s#/;>*_!<|=-]+/, ""));
}

// Skip leading comments until we find substantive content. This is a link
// heuristic, not a parser or proof that the linked code was exercised.
function hasCode(path: string, lines: string[]) {
  const doubleDash = /\.(?:sql|lua)$/i.test(path);
  let end: string | undefined;
  for (const raw of lines) {
    let line = raw.trimStart();
    while (line) {
      if (end) {
        const close = line.indexOf(end);
        if (close < 0) break;
        line = line.slice(close + end.length).trimStart();
        end = undefined;
        continue;
      }
      if (/\.php$/i.test(path) && /^<\?php\b/i.test(line)) {
        line = line.slice(5).trimStart();
        continue;
      }
      if (/\.xml$/i.test(path) && /^<\?xml\b/i.test(line)) {
        end = "?>";
        line = line.slice(5);
        continue;
      }
      const lua = /\.lua$/i.test(path) && /^--\[(=*)\[/.exec(line);
      if (lua) {
        end = `]${lua[1]}]`;
        line = line.slice(lua[0].length);
      } else if (line.startsWith("/*")) {
        end = "*/";
        line = line.slice(2);
      } else if (line.startsWith("<!--")) {
        end = "-->";
        line = line.slice(4);
      } else if (line.startsWith("<#") && /\.ps1$/i.test(path)) {
        end = "#>";
        line = line.slice(2);
      } else if (/^=begin\b/.test(line) && /\.rb$/i.test(path)) {
        end = "=end";
        break;
      } else {
        if (
          /^(?:\/\/|#|;)/.test(line) ||
          (doubleDash && line.startsWith("--")) ||
          (/\.properties$/i.test(path) && line.startsWith("!"))
        )
          break;
        const body = line.replace(marker, "");
        if (raw.length <= 4096 && !placeholder.test(body) && /[\p{L}\p{N}]/u.test(body))
          return true;
        break;
      }
    }
  }
  return false;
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
    for (const [i, line] of lines.entries()) {
      if (line.length > 4096 || !line.includes("[")) continue;
      const body = line.replace(marker, "");
      if (unfinished(body) || (documentation && !/\p{L}/u.test(body))) continue;
      for (const match of line.matchAll(marker)) {
        const id = match[1];
        if (!id || !ids.has(id) || markers.has(id)) continue;

        markers.set(id, i + 1);
      }
    }
    if (!documentation && !hasCode(path, lines)) markers.clear();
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
