import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verify } from "../src/drafts/sandbox.ts";

test("sandbox requires a fixed command and blocks mount-option injection", async () => {
  const signal = AbortSignal.timeout(5000);
  await assert.rejects(verify("/unsafe,dst=/", "image", ["check"], signal));
  await assert.rejects(verify("/tmp", "image", [], signal));
});
test("Docker receives a read-only offline non-root invocation and a cleanup, without the host secret", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-sandbox-"));
  const old = process.env.PATH;
  try {
    const trace = join(dir, "trace");
    writeFileSync(
      join(dir, "docker"),
      `#!/bin/sh
echo "$@" >> "${trace}"
test -z "$HEXYBOT_TEST_KEY"
`,
      { mode: 0o700 },
    );
    process.env.PATH = dir;
    process.env.HEXYBOT_TEST_KEY = "synthetic";
    await verify(
      dir,
      `node@sha256:${"a".repeat(64)}`,
      ["node", "--test"],
      AbortSignal.timeout(5000),
    );
    const lines = readFileSync(trace, "utf8").trim().split("\n");
    assert.equal(lines.length, 2);
    for (const arg of [
      "--network=none",
      "--read-only",
      "--pull=never",
      "--user=65534:65534",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "dst=/workspace,readonly",
      "--entrypoint node",
    ])
      assert.ok(lines[0]?.includes(arg), arg);
    assert.match(lines[1] ?? "", /rm -f -v hexybot-/);
  } finally {
    process.env.PATH = old;
    delete process.env.HEXYBOT_TEST_KEY;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the browser failure channel reports classifications but no page content", async () => {
  const { BuildFailure } = await import("../src/drafts/sandbox.ts");
  const message = new BuildFailure(
    1,
    "ScreenshotMismatch private\nLayoutOverflow\nBrowserError",
  ).describe(new Set());
  assert.match(message, /ScreenshotMismatch/);
  assert.match(message, /LayoutOverflow/);
  assert.doesNotMatch(message, /private/);
});

test("offline sandbox preflight identifies the failing stage without printing Docker output", async () => {
  const { checkSandbox } = await import("../scripts/sandbox-preflight.ts");
  const dir = mkdtempSync(join(tmpdir(), "hexy-probe-"));
  const old = process.env.PATH;
  try {
    process.env.PATH = dir;
    for (const [match, reason] of [
      ["info", "Docker socket"],
      ["image inspect", "pinned image"],
      ["run --name", "fixture mount"],
      ["no-such-argument", ""],
    ]) {
      writeFileSync(
        join(dir, "docker"),
        `#!/bin/sh
case "$*" in *"${match}"*) echo "private diagnostic" >&2; exit 1;; esac
exit 0
`,
        { mode: 0o700 },
      );
      if (reason)
        await assert.rejects(
          checkSandbox(),
          (error: Error) =>
            error.message.includes(reason) && !error.message.includes("private diagnostic"),
        );
      else await checkSandbox();
    }
  } finally {
    process.env.PATH = old;
    rmSync(dir, { recursive: true, force: true });
  }
});
