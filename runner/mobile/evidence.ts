export function classifyReplay(
  replays: { captured: boolean; passed: boolean; missing: boolean }[],
) {
  if (
    replays.length !== 2 ||
    replays.some(({ captured, passed, missing }) => !captured || passed === missing)
  ) {
    return "blocked";
  }
  if (replays[0]?.passed !== replays[1]?.passed) return "flaky";
  return replays[0]?.passed ? "not reproduced" : "reproduced";
}
