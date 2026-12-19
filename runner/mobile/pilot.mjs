import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { constants, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { classifyReplay } from "./evidence.ts";
import { androidReplays } from "./pilot/android.mjs";

const [platform, device, destination] = process.argv.slice(2);
if (
  !destination ||
  !device ||
  !(
    (platform === "ios" && /^[a-f\d-]{36}$/i.test(device)) ||
    (platform === "android" && /^emulator-\d+$/.test(device))
  )
) {
  throw Error("Usage: node runner/mobile/pilot.mjs ios|android device-id new-output-directory");
}
const out = resolve(destination);
mkdirSync(out);
const scratch = mkdtempSync(join(tmpdir(), "hexybot-checkout-"));
const fixture = join(import.meta.dirname, "pilot");
const maxBuffer = 1024 * 1024;
const capture = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf8", timeout: 30_000, maxBuffer }).trim();
const androidNative =
  platform === "android" && process.env.HEXYBOT_ANDROID_DRIVER === "uiautomator";
const expected = platform === "ios" ? "reproduced" : "not reproduced";
const result = { base: "blocked", candidate: "blocked" };
const report = {
  schema: 1,
  case: "checkout-at-large-text",
  platform,
  target: "",
  driver: androidNative ? "uiautomator" : "maestro",
  os: "",
  revision: "",
  sourceModified: false,
  run: process.env.GITHUB_RUN_ID ?? null,
  attempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
  textSize: platform === "ios" ? "accessibility-large" : "1.5",
  expected: "Place order is reachable and displays Order confirmed",
  result,
};
function maestroReplays(dir) {
  for (const flow of ["replay.yaml", "checkout.yaml"]) {
    copyFileSync(join(fixture, flow), join(dir, flow));
  }
  const execution = spawnSync(
    "maestro",
    [
      "--device",
      device,
      "test",
      "--no-ansi",
      "--test-output-dir",
      dir,
      "--debug-output",
      dir,
      "replay.yaml",
    ],
    {
      cwd: dir,
      encoding: "utf8",
      timeout: 150_000,
      killSignal: constants.signals.SIGKILL,
      maxBuffer,
    },
  );
  if (execution.status !== 0 && process.env.HEXYBOT_PILOT_DEBUG === "1") {
    process.stderr.write(execution.stdout ?? "");
    process.stderr.write(execution.stderr ?? "");
  }
  const screenshots = readdirSync(dir, { recursive: true }).filter((file) => file.endsWith(".png"));
  const screenshot = (name) => {
    const files = screenshots.filter((file) => basename(file) === name);
    return files.length === 1 ? join(dir, files[0]) : undefined;
  };
  return [1, 2].map((repeat) => {
    const name = `checkout-${repeat}.png`;
    const png = screenshot(name);
    if (png && png !== join(dir, name)) copyFileSync(png, join(dir, name));
    return {
      captured: Boolean(png),
      passed: execution.status === 0 && Boolean(screenshot(`confirmed-${repeat}.png`)),
      missing: execution.status === 0 && Boolean(screenshot(`missing-${repeat}.png`)),
    };
  });
}

try {
  report.revision = capture("git", ["rev-parse", "HEAD"]);
  report.sourceModified = Boolean(
    capture("git", ["status", "--porcelain", "--untracked-files=normal", "--", "runner/mobile"]),
  );
  if (platform === "ios") {
    const { devices } = JSON.parse(
      capture("xcrun", ["simctl", "list", "devices", "booted", "--json"]),
    );
    for (const [runtime, entries] of Object.entries(devices)) {
      const simulator = entries.find(({ udid }) => udid === device);
      if (!simulator) continue;
      report.target = simulator.deviceTypeIdentifier;
      report.os = runtime;
      break;
    }
    if (!report.target || !report.os) throw Error("The selected iOS simulator is not booted");
  } else {
    const adb = (args) => capture("adb", ["-s", device, ...args]);
    if (adb(["shell", "getprop", "sys.boot_completed"]) !== "1") {
      throw Error("The selected Android emulator has not finished booting");
    }
    report.target = adb(["emu", "avd", "name"]).split(/\r?\n/)[0];
    report.os = adb(["shell", "getprop", "ro.build.fingerprint"]);
  }
  for (const variant of ["base", "candidate"]) {
    execFileSync(
      "bash",
      [join(fixture, "build.sh"), platform, device, variant, join(scratch, variant)],
      {
        timeout: 120_000,
        stdio: "inherit",
      },
    );
    const dir = join(scratch, variant);
    try {
      const replays = androidNative ? androidReplays(device, dir) : maestroReplays(dir);
      result[variant] = classifyReplay(replays);
    } finally {
      for (const repeat of [1, 2]) {
        const png = join(dir, `checkout-${repeat}.png`);
        if (existsSync(png)) copyFileSync(png, join(out, `${variant}-${repeat}.png`));
      }
    }
  }
} finally {
  const screenshots = ["base-1.png", "candidate-1.png"].map((name, index) =>
    existsSync(join(out, name))
      ? `![${index === 0 ? "Seeded build" : "Fixed build"}](${name})`
      : "Capture unavailable",
  );
  writeFileSync(
    join(out, "report.md"),
    [
      `# Checkout replay on ${platform}`,
      "",
      `Fixture revision: ${report.revision || "Unavailable"}${report.sourceModified ? " (modified working tree)" : ""}`,
      `Device profile: ${report.target || "Unavailable"}`,
      `OS image: ${report.os || "Unavailable"}`,
      `Driver: ${report.driver}`,
      `Text size: ${report.textSize}`,
      ...(report.run
        ? [`Actions run: ${report.run} (attempt ${report.attempt ?? "unavailable"})`]
        : []),
      "",
      "Open Checkout at the configured large text size. Confirm Place order is visible,",
      "tap it, and expect Order confirmed.",
      "",
      `Seeded build: **${result.base}**. Fixed build: **${result.candidate}**.`,
      "",
      "| Seeded build | Fixed build |",
      "| --- | --- |",
      `| ${screenshots.join(" | ")} |`,
      "",
    ].join("\n"),
  );
  writeFileSync(join(out, "result.json"), `${JSON.stringify(report, null, 2)}\n`);
  rmSync(scratch, { recursive: true, force: true });
}
console.log(`${platform}: base ${result.base}, candidate ${result.candidate}`);
if (result.base !== expected || result.candidate !== "not reproduced") process.exitCode = 1;
