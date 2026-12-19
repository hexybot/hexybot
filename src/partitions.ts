import { digest, riskyText } from "./core.ts";
import { sourceText } from "./drafts/tree.ts";
import { object, requireValue as ok } from "./github/rest.ts";
import type { Engine } from "./review.ts";
import type { TeamSteps } from "./teams.ts";

// The parent retains all Git and execution authority. Workers edit separate JSON snapshots.
export function partitionEngine(groups: string[][], engines: Engine[], steps?: TeamSteps): Engine {
  const paths = groups.flat();
  ok(
    groups.length >= 2 &&
      groups.length <= 3 &&
      groups.length === engines.length &&
      groups.every((g) => g.length) &&
      new Set(paths).size === paths.length,
  );
  return async (system, data, signal) => {
    const { files, goal, guidance } = object(JSON.parse(data));
    ok(Array.isArray(files) && files.length === paths.length);
    const original = new Map(files.map((f) => [object(f).path, object(f)]));
    ok(paths.every((p) => original.has(p)));
    const binding = digest(["partition-v2", groups, system, data]);
    const results = await Promise.allSettled(
      groups.map(async (group, i) => {
        const run = engines[i];
        ok(run);
        signal.throwIfAborted();
        const key = digest([binding, i]);
        const prior = steps?.read(i, key);
        const raw =
          prior ??
          (await run(
            system +
              " Work only on this independent partition. Use full replacement content. Return an empty edits array if unchanged.",
            JSON.stringify({ goal, guidance, files: group.map((p) => original.get(p)) }),
            signal,
          ));
        signal.throwIfAborted();
        ok(Buffer.byteLength(raw) <= 65536 && !riskyText.test(raw));
        const response = object(JSON.parse(raw)),
          edits = response.edits;
        ok(
          Object.keys(response).length === 1 &&
            Array.isArray(edits) &&
            edits.length <= group.length,
        );
        const seen = new Set<string>();
        for (const e of edits) {
          const { path, before, content } = object(e);
          ok(
            Object.keys(e).length === 3 &&
              typeof path === "string" &&
              group.includes(path) &&
              !seen.has(path) &&
              before === original.get(path)?.before &&
              typeof content === "string" &&
              content.trim().length > 0 &&
              Buffer.byteLength(content) <= 32768 &&
              sourceText(Buffer.from(content)) === content &&
              !riskyText.test(content),
          );
          seen.add(path);
        }
        if (prior === undefined && Buffer.byteLength(raw) <= 16384) steps?.save(i, key, raw);
        return edits;
      }),
    );
    const edits = results.flatMap((r) => {
      if (r.status === "rejected") throw r.reason;
      return r.value;
    });
    ok(edits.length);
    return JSON.stringify({ edits });
  };
}
