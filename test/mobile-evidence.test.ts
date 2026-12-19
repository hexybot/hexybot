import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { classifyReplay } from "../runner/mobile/evidence.ts";

test("classifies repeatable findings, flaky runs and infrastructure failures", () => {
  const absent = { captured: true, passed: false, missing: true };
  const passed = { captured: true, passed: true, missing: false };
  assert.equal(classifyReplay([absent, absent]), "reproduced");
  assert.equal(classifyReplay([passed, passed]), "not reproduced");
  assert.equal(classifyReplay([absent, passed]), "flaky");
  assert.equal(classifyReplay([absent, { ...absent, captured: false }]), "blocked");
  assert.equal(classifyReplay([absent, { ...absent, missing: false }]), "blocked");
  assert.equal(classifyReplay([absent]), "blocked");
});

test("a blocked Android replay retains its capture and records device provenance", (t) => {
  const bin = mkdtempSync(join(tmpdir(), "hexybot-mobile-test-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const output = join(bin, "evidence");
  writeFileSync(join(bin, "bash"), '#!/bin/sh\nmkdir -p "$5"\n', { mode: 0o700 });
  writeFileSync(
    join(bin, "adb"),
    `#!${process.execPath}
const [, , , , ...args] = process.argv;
switch (args.slice(0, 2).join(" ")) {
  case "emu avd": console.log("Small_Phone_36"); break;
  case "shell getprop": console.log(args[2] === "sys.boot_completed" ? "1" : "android-test-image"); break;
  case "exec-out cat":
    if (process.env.PILOT_TEST_CONFIRMS === "1")
      console.log('<node package="org.hexybot.checkoutpilot" text="Order confirmed"/>');
    console.log('<hierarchy><node package="org.hexybot.checkoutpilot" text="Checkout"/><node package="org.hexybot.checkoutpilot" text="Place order" bounds="[0,0][10,10]"/></hierarchy>');
    break;
  case "exec-out screencap": process.stdout.write(Buffer.from("89504e470d0a1a0a", "hex")); break;
  case "shell input": process.exitCode = process.env.PILOT_TEST_CONFIRMS === "1" ? 0 : 1; break;
}
`,
    { mode: 0o700 },
  );
  const device = `emulator-${process.pid}`;
  const lockRoot = join(homedir(), ".hexybot", "simulator-locks");
  const lock = join(lockRoot, `android-${device}`);
  const run = (destination: string, confirms = false) =>
    spawnSync(process.execPath, ["runner/mobile/pilot.mjs", "android", device, destination], {
      env: {
        ...process.env,
        PATH: [bin, process.env.PATH].join(delimiter),
        HEXYBOT_ANDROID_DRIVER: "uiautomator",
        GITHUB_RUN_ID: "42",
        GITHUB_RUN_ATTEMPT: "3",
        PILOT_TEST_CONFIRMS: confirms ? "1" : "0",
      },
      timeout: 15_000,
      encoding: "utf8",
    });
  mkdirSync(lockRoot, { recursive: true });
  mkdirSync(lock);
  try {
    const overlapping = run(join(bin, "overlap"));
    assert.equal(overlapping.status, 1);
    assert.match(overlapping.stderr, /Device is reserved by a pilot run/);
  } finally {
    rmdirSync(lock);
  }
  const execution = run(output);
  assert.equal(execution.status, 1, execution.stderr);
  assert.match(execution.stderr, /shell input tap/);
  const result = JSON.parse(readFileSync(join(output, "result.json"), "utf8"));
  assert.equal(result.result.base, "blocked");
  const report = readFileSync(join(output, "report.md"), "utf8");
  for (const value of [
    "Device profile: Small_Phone_36",
    "OS image: android-test-image",
    "Driver: uiautomator",
    "Text size: 1.5",
    "Actions run: 42 (attempt 3)",
  ]) {
    assert.ok(report.includes(value), `Missing provenance: ${value}`);
  }
  assert.equal(readFileSync(join(output, "base-1.png")).toString("hex"), "89504e470d0a1a0a");
  assert.match(report, /base checkout\]\(base-1\.png\)/);
  const complete = join(bin, "complete");
  const passed = run(complete, true);
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(
    readFileSync(join(complete, "candidate-confirmed-2.png")).toString("hex"),
    "89504e470d0a1a0a",
  );
  assert.match(readFileSync(join(complete, "report.md"), "utf8"), /candidate-confirmed-1\.png/);
});
