import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { runFarm } from "../runner/mobile/farm.ts";

test("farm profiles wait for the selected suite and use a fixed artifact layout", (t) => {
  const dir = stage(t);

  for (const [profile, expected] of [
    [
      ["firebase-android", "demo-project", "Pixel2", "30"],
      [
        "gcloud",
        "firebase",
        "test",
        "android",
        "run",
        "--project=demo-project",
        "--device=model=Pixel2,version=30",
        "--quiet",
        "--type=instrumentation",
        "--app=build/app.apk",
        "--test=build/test.apk",
      ],
    ],
    [
      ["firebase-ios", "demo-project", "iphone13", "16.2"],
      [
        "gcloud",
        "firebase",
        "test",
        "ios",
        "run",
        "--project=demo-project",
        "--device=model=iphone13,version=16.2",
        "--quiet",
        "--test=build/xctest.zip",
      ],
    ],
    [
      ["sauce", "web"],
      [
        "saucectl",
        "run",
        "--config",
        ".sauce/web.yml",
        "--select-suite",
        "hexybot",
        "--retries",
        "0",
        "--dry-run=false",
        "--async=false",
      ],
    ],
    [
      ["sauce", "ios"],
      [
        "saucectl",
        "run",
        "--config",
        ".sauce/ios.yml",
        "--select-suite",
        "hexybot",
        "--retries",
        "0",
        "--dry-run=false",
        "--async=false",
      ],
    ],
    [
      ["sauce", "android"],
      [
        "saucectl",
        "run",
        "--config",
        ".sauce/android.yml",
        "--select-suite",
        "hexybot",
        "--retries",
        "0",
        "--dry-run=false",
        "--async=false",
      ],
    ],
  ] as const) {
    let calls = 0;
    runFarm(
      profile,
      (file, args, options) => {
        calls++;
        assert.deepEqual([file, ...args], expected);
        assert.equal(options.shell, false);
        assert.equal(options.timeout, 1_800_000);
        assert.equal(options.cwd, dir);
        return { status: 0 };
      },
      dir,
    );
    assert.equal(calls, 1);
  }
});

test("unknown or incomplete profiles and injected flags never start a farm", () => {
  for (const args of [
    [],
    ["local"],
    ["sauce", "../ios"],
    ["sauce", "ios", "--async"],
    ["firebase-ios", "demo-project", "iphone"],
    ["firebase-android", "demo-project", "x,locale=y", "30"],
    ["firebase-ios", "--async", "iphone", "16"],
  ]) {
    let called = false;
    assert.throws(() =>
      runFarm(args, () => {
        called = true;
        return { status: 0 };
      }),
    );
    assert.equal(called, false);
  }
});

test("failed tests, timeouts and missing CLIs fail closed without retry or raw output", () => {
  for (const status of [1, 10, null]) {
    let calls = 0;
    assert.throws(
      () =>
        runFarm(["sauce", "android"], () => {
          calls++;
          return { status, ...(status === null ? { error: new Error("private") } : {}) };
        }),
      /^Error: Device farm did not pass/,
    );
    assert.equal(calls, 1);
  }
});

test("farm CLI propagates provider failure without forwarding private logs", {
  skip: process.platform === "win32",
}, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fake-farm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const code of [0, 10]) {
    writeFileSync(
      join(dir, "saucectl"),
      `#!/bin/sh
echo private
echo private >&2
exit ${code}
`,
      { mode: 0o700 },
    );
    const result = spawnSync(process.execPath, ["runner/mobile/farm.ts", "sauce", "ios"], {
      encoding: "utf8",
      env: { PATH: dir },
    });
    assert.equal(result.status, code === 0 ? 0 : 1);
    assert.doesNotMatch(result.stdout + result.stderr, /private/);
    assert.match(result.stdout + result.stderr, code === 0 ? /Device farm passed/ : /exit 10/);
  }
});

function stage(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "farm-stage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "build"));
  for (const name of ["app.apk", "test.apk", "xctest.zip"])
    writeFileSync(join(dir, "build", name), "fixture");
  return dir;
}
test("Firebase rejects linked files, linked build roots and directories before upload", {
  skip: process.platform === "win32",
}, (t) => {
  for (const path of ["build/app.apk", "build/test.apk", "build", "directory"]) {
    const dir = stage(t);
    const target = join(dir, path === "directory" ? "build/test.apk" : path);
    rmSync(target, { recursive: true });
    if (path === "directory") mkdirSync(target);
    else
      symlinkSync(
        path === "build" ? join(stage(t), "build") : join(dir, "build/xctest.zip"),
        target,
      );
    let calls = 0;
    assert.throws(
      () =>
        runFarm(
          ["firebase-android", "demo-project", "Pixel2", "30"],
          () => {
            calls++;
            return { status: 0 };
          },
          dir,
        ),
      /staging/,
    );
    assert.equal(calls, 0);
  }
});
test("Actions reruns require reconciliation even on a fresh runner", () => {
  let calls = 0;
  const execute = () => {
    calls++;
    return { status: 0 };
  };
  const env = { GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "2" };
  for (const receipt of [undefined, "123:1", "456:2"])
    assert.throws(
      () => runFarm(["sauce", "ios"], execute, ".", { ...env, HEXYBOT_FARM_RECONCILED: receipt }),
      /reconcile/,
    );
  assert.equal(calls, 0);
  runFarm(["sauce", "ios"], execute, ".", { ...env, HEXYBOT_FARM_RECONCILED: "123:2" });
  assert.equal(calls, 1);
});
