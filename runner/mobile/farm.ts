import { spawnSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";

function command([profile, project, model, version, ...extra]: readonly string[]): [
  string,
  string[],
] {
  if (
    profile === "sauce" &&
    (project === "ios" || project === "android" || project === "web") &&
    model === undefined
  ) {
    return [
      "saucectl",
      [
        "run",
        "--config",
        `.sauce/${project}.yml`,
        "--select-suite",
        "hexybot",
        "--retries",
        "0",
        "--dry-run=false",
        "--async=false",
      ],
    ];
  }
  if (
    (profile === "firebase-ios" || profile === "firebase-android") &&
    project &&
    /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) &&
    model &&
    /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(model) &&
    version &&
    /^\d{1,3}(\.\d{1,3}){0,2}$/.test(version) &&
    !extra.length
  ) {
    const android = profile === "firebase-android";
    return [
      "gcloud",
      [
        "firebase",
        "test",
        android ? "android" : "ios",
        "run",
        `--project=${project}`,
        `--device=model=${model},version=${version}`,
        "--quiet",
        ...(android
          ? ["--type=instrumentation", "--app=build/app.apk", "--test=build/test.apk"]
          : ["--test=build/xctest.zip"]),
      ],
    ];
  }
  throw Error(
    "Expected sauce ios|android|web or firebase-ios|firebase-android PROJECT MODEL VERSION",
  );
}

type Execute = (
  file: string,
  args: string[],
  options: { cwd: string; shell: false; timeout: number; stdio: "ignore"; killSignal: "SIGKILL" },
) => { status: number | null; error?: Error };

export function runFarm(
  profile: readonly string[],
  execute: Execute = spawnSync,
  cwd = process.cwd(),
  env: NodeJS.ProcessEnv = {},
) {
  const [file, args] = command(profile);
  if (env.GITHUB_ACTIONS === "true" && env.GITHUB_RUN_ATTEMPT !== "1") {
    const { GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt } = env;
    if (!id || !attempt || env.HEXYBOT_FARM_RECONCILED !== `${id}:${attempt}`)
      throw Error("Before retrying, reconcile prior device sessions and approve this run attempt.");
  }
  if (file === "gcloud") {
    const build = join(cwd, "build");
    const names = profile[0] === "firebase-ios" ? ["xctest.zip"] : ["app.apk", "test.apk"];
    if (
      !lstatSync(build, { throwIfNoEntry: false })?.isDirectory() ||
      names.some((name) => {
        const stat = lstatSync(join(build, name), { throwIfNoEntry: false });
        return !stat?.isFile() || stat.nlink !== 1;
      })
    )
      throw Error("Invalid Firebase staging directory or artifact");
  }
  const result = execute(file, args, {
    cwd,
    shell: false,
    timeout: 30 * 60_000,
    stdio: "ignore",
    killSignal: "SIGKILL",
  });
  if (result.error || result.status !== 0)
    throw Error(
      `Device farm did not pass (${file}, exit ${result.status ?? "unavailable"}). Check the runner and provider dashboard before retrying.`,
    );
}

// Node 24.0 and 24.1 lack import.meta.main.
if (
  import.meta.main ??
  (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename)
) {
  try {
    runFarm(process.argv.slice(2), spawnSync, process.cwd(), process.env);
    console.log("Device farm passed");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Device farm failed");
    process.exitCode = 1;
  }
}
