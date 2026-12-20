import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { gitHash } from "../src/drafts/tree.ts";
import { formatEngine } from "../src/sources/format.ts";

test("pinned formatter requires a reproducible, idempotent whitespace change to the allowed file", async () => {
  const path = "src/example.ts",
    content = "const x=1;\n",
    formatted = "const x = 1;\n";
  const config = { path, image: "local@sha256:" + "b".repeat(64) };
  const input = (value: string) =>
    JSON.stringify({
      files: [{ path, content: value, before: gitHash("blob", Buffer.from(value)) }],
    });
  const run = (value: string, fn: (s: string) => string) =>
    formatEngine(config, async (root) =>
      Buffer.from(fn(await readFile(join(root, path), "utf8"))).toString("base64"),
    )("", input(value), new AbortController().signal);
  assert.equal(JSON.parse(await run(content, () => formatted)).edits[0].content, formatted);
  await assert.rejects(run(formatted, () => formatted));
  await assert.rejects(run(content, () => "const x = 2;\n"));
  await assert.rejects(run(content, (s) => " " + s));
  await assert.rejects(run(content, () => "const x = 1; // new"));
});

test("a formatting repair cannot read an unlisted target or substitute another blob", async () => {
  const config = { path: "src/target.ts", image: "local@sha256:" + "b".repeat(64) };
  let calls = 0;
  const engine = formatEngine(config, async () => {
    calls++;
    return "";
  });
  for (const path of ["src/other.ts", config.path]) {
    const data = JSON.stringify({
      files: [{ path, before: "a".repeat(40), content: "const x=1;" }],
    });
    await assert.rejects(engine("", data, new AbortController().signal));
  }
  assert.equal(calls, 0);
  assert.throws(() => formatEngine({ ...config, image: "local:latest" }));
  assert.throws(() => formatEngine({ ...config, path: "../escape" }));
});
