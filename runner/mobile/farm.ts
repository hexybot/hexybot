import { spawnSync } from "node:child_process";

function command([profile, project, model, version, ...extra]: readonly string[]): [
  string,
  string[],
] {
  if (profile === "sauce" && (project === "ios" || project === "android") && model === undefined) {
    return ["saucectl", ["run", "--config", `.sauce/${project}.yml`]];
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
  throw Error("Expected sauce ios|android or firebase-ios|firebase-android PROJECT MODEL VERSION");
}

type Execute = (
  file: string,
  args: string[],
  options: { shell: false; timeout: number; stdio: "ignore"; killSignal: "SIGKILL" },
) => { status: number | null; error?: Error };

export function runFarm(profile: readonly string[], execute: Execute = spawnSync) {
  const [file, args] = command(profile);
  const result = execute(file, args, {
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

if (import.meta.main) {
  try {
    runFarm(process.argv.slice(2));
    console.log("Device farm passed");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Device farm failed");
    process.exitCode = 1;
  }
}
