/** Estimate runner minutes before included allowances and runner-specific pricing. Each job is rounded up separately before the durations are added. */
export function estimateMinutes(seconds: number[]): number {
  if (seconds.length === 0 || seconds.some((s) => !Number.isFinite(s) || s < 0)) {
    throw new RangeError("Provide the nonnegative duration of each job in seconds.");
  }
  return seconds.reduce((sum, s) => sum + Math.ceil(s / 60), 0);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const json = args[0] === "--json";
  const durations = json ? args.slice(1) : args;
  if (
    !durations.length ||
    durations.some((s) => !/^\d+(?:\.\d+)?$/.test(s) || !Number.isFinite(Number(s)))
  ) {
    console.error("Usage: npm run minutes -- [--json] <job-seconds> [job-seconds …]");
    process.exitCode = 2;
  } else {
    const minutes = estimateMinutes(durations.map(Number));
    if (json) {
      console.log(JSON.stringify({ minutes }));
    } else {
      console.log(
        `${minutes} rounded runner minute(s) for ${durations.length} job(s), before allowances. Standard public runners are free.`,
      );
    }
  }
}
