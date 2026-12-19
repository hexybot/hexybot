import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
    console.log('<hierarchy><node package="org.hexybot.checkoutpilot" text="Checkout"/><node package="org.hexybot.checkoutpilot" text="Place order" bounds="[0,0][10,10]"/></hierarchy>');
    break;
  case "exec-out screencap": process.stdout.write(Buffer.from("89504e470d0a1a0a", "hex")); break;
  case "shell input": process.exitCode = 1; break;
}
`,
    { mode: 0o700 },
  );
  const execution = spawnSync(
    process.execPath,
    ["runner/mobile/pilot.mjs", "android", "emulator-5554", output],
    {
      env: {
        ...process.env,
        PATH: [bin, process.env.PATH].join(delimiter),
        HEXYBOT_ANDROID_DRIVER: "uiautomator",
        GITHUB_RUN_ID: "42",
        GITHUB_RUN_ATTEMPT: "3",
      },
      timeout: 15_000,
      encoding: "utf8",
    },
  );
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
  assert.match(report, /Seeded build\]\(base-1\.png\)/);
});
