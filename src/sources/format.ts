import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxOutput } from "../drafts/sandbox.ts";
import { gitHash, materialize, safePath } from "../drafts/tree.ts";
import { object, requireValue as ok } from "../github/rest.ts";
import type { Engine } from "../review.ts";

export type Formatter = { image: string; path: string };

// The pinned formatter must verify semantic equivalence before emitting UTF-8 as base64.
export function formatEngine({ image, path }: Formatter, run = sandboxOutput): Engine {
  safePath(path);
  ok(/^[a-z0-9][a-z0-9._:/-]*@sha256:[a-f0-9]{64}$/.test(image) && image.length <= 300);
  return async (_, data, signal) => {
    const { files } = object(JSON.parse(data));
    ok(Array.isArray(files));
    const matches = files.map(object).filter((f) => f.path === path);
    const file = matches[0];
    ok(matches.length === 1 && file && typeof file.content === "string");
    const { content, before } = file;
    ok(gitHash("blob", Buffer.from(content)) === before);
    const root = await mkdtemp(join(await realpath(tmpdir()), "hexy-format-"));
    try {
      let pass = 0;
      const format = async (source: string) => {
        const dir = join(root, String(pass++));
        await materialize(dir, [{ path, mode: "100644", sha: before, bytes: Buffer.from(source) }]);
        const result = await run(dir, image, ["/check/format", path], signal);
        const text = Buffer.from(result, "base64").toString("utf8");
        ok(
          text.length > 0 &&
            Buffer.byteLength(text) <= 49152 &&
            Buffer.from(text).toString("base64") === result,
        );
        return text;
      };
      const formatted = await format(content);
      // Allow wrapping, indentation and optional trailing commas only.
      const compact = (s: string) => s.replace(/\s+/g, "").replace(/,(?=[)}\]])/g, "");
      ok(
        content !== formatted &&
          compact(content) === compact(formatted) &&
          (await format(formatted)) === formatted,
      );
      return JSON.stringify({ edits: [{ path, before, content: formatted }] });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };
}
