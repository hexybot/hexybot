import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("explicit local shadow uses a bounded summary without provider secrets or raw patches", (t) => {
  const root = mkdtempSync(join(tmpdir(), "panda-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const python = join(root, "python");
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [
        "src/cli.ts",
        "route",
        "auto",
        "examples/router.json",
        "issue",
        "examples/shadow.json",
        "--dry-run",
        ...args,
      ],
      {
        encoding: "utf8",
        env: {
          HEXYBOT_MODEL_KEY: "private",
          HEXYBOT_PANDA_PYTHON: python,
          HEXYBOT_PANDA_ARTIFACTS: root,
        },
      },
    );
  const baseline = run();
  assert.equal(baseline.status, 0);
  const before = JSON.parse(baseline.stdout);
  assert.ok(!("panda" in before));
  writeFileSync(
    python,
    `#!/bin/sh
[ -z "$HEXYBOT_MODEL_KEY" ] && [ "$1" = "-I" ] || exit 2
read -r line
case "$line" in *candidates*|*category*|*workerCalls*) exit 3;; esac
echo '[{"category":"bugfix","difficulty":9,"ms":2}]'
`,
    { mode: 0o700 },
  );
  const shadow = run("--panda");
  assert.equal(shadow.status, 0, shadow.stderr);
  const { panda, ...rest } = JSON.parse(shadow.stdout);
  assert.deepEqual(rest, before);
  assert.equal(panda.category, "bugfix");
  assert.equal(panda.suggestedKind, "team");
  for (const output of ["bad", '[{"category":"private","difficulty":1,"ms":1}]', "[]"]) {
    writeFileSync(python, `#!/bin/sh\necho '${output}'\n`);
    const failed = run("--panda");
    assert.equal(failed.status, 0);
    assert.deepEqual(JSON.parse(failed.stdout), { ...before, panda: { unavailable: true } });
    assert.doesNotMatch(failed.stderr + failed.stdout, /private/);
  }
});

test("summaries omit source, paths and candidate text, retaining bounded task context", async () => {
  const { summary } = await import("../src/panda.ts");
  const { snapshot } = await import("../src/core.ts");
  const review = summary(
    snapshot([{ path: "billing-private.ts", patch: "@@ -0,0 +1 @@\n+private body" }]),
  );
  assert.equal(review.files, 1);
  assert.match(review.text, /sensitive/);
  assert.doesNotMatch(review.text, /private|billing/);
  const advice = summary({
    task: "issue",
    input: { title: "Example", body: `${"a".repeat(3000)}end`, candidates: ["private"] },
  });
  assert.doesNotMatch(advice.text, /private/);
  assert.ok(advice.text.length < 1600 && advice.text.endsWith("end"));
});

test("the replay averages the middle timings for an even-sized sample", (t) => {
  const root = mkdtempSync(join(tmpdir(), "panda-bench-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const python = join(root, "python");
  writeFileSync(
    python,
    `#!/bin/sh
cat >/dev/null
awk 'BEGIN { printf "["; for (i=1;i<=114;i++) printf "%s{\\"category\\":\\"bugfix\\",\\"difficulty\\":3,\\"ms\\":%d}", (i==1?"":","), i; print "]" }'
`,
    { mode: 0o700 },
  );
  const replay = spawnSync(process.execPath, ["scripts/bench-router.ts", python, root], {
    encoding: "utf8",
  });
  assert.equal(replay.status, 0, replay.stderr);
  assert.equal(JSON.parse(replay.stdout).panda.medianMs, 57.5);
});
