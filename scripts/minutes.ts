/** Estimate runner minutes before included allowances and runner-specific pricing. */
export function estimateMinutes(seconds: number[]): number {
  if (seconds.length === 0 || seconds.some((s) => !Number.isFinite(s) || s < 0)) {
    throw new RangeError("Provide the nonnegative duration of each job in seconds.");
  }
  return seconds.reduce((sum, s) => sum + Math.ceil(s / 60), 0);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (!args.length || args.some((s) => !/^\d+(?:\.\d+)?$/.test(s) || !Number.isFinite(Number(s)))) {
    console.error("Usage: npm run minutes -- <job-seconds> [job-seconds …]");
    process.exitCode = 2;
  } else {
    const minutes = estimateMinutes(args.map(Number));
    console.log(
      `${minutes} rounded runner minute(s) for ${args.length} job(s), before allowances. Standard public runners are free.`,
    );
  }
}
