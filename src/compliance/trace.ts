import type { Policy } from "./index.ts";
import type { ObserveBlob } from "./local.ts";

export type Release = NonNullable<Policy["release"]>;
const placeholder = /\b(?:todo|tbd|fixme|placeholder|pending)\b/i;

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
    let hasCode = false;
    const documentation = release.requirements.some(
      (r) => r.document === path || r.design === path,
    );
    for (const [i, line] of lines.entries()) {
      if (line.length > 4096 || placeholder.test(line)) continue;
      if (!documentation && !/^\s*(?:\/\/|#|\/\*|\*)/.test(line) && /[\p{L}\p{N}]/u.test(line))
        hasCode = true;
      if (documentation && !/\p{L}/u.test(line.replace(/\[[\w.-]+\/[\w.-]+\]/g, ""))) continue;
      for (const match of line.matchAll(/\[([a-zA-Z][\w.-]{0,47}\/[a-zA-Z][\w.-]{0,47})\]/g)) {
        const id = match[1];
        if (!id || !ids.has(id) || markers.has(id)) continue;

        markers.set(id, i + 1);
      }
    }
    if (!documentation && !hasCode) markers.clear();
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
