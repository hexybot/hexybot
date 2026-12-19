import { AsyncLocalStorage } from "node:async_hooks";

type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };
type Sample = Tokens & { estimatedCostUsd?: number };

export const modelUsage = new AsyncLocalStorage<(sample: Sample) => void>();

export function recordModelUsage(
  { input, output, cacheRead, cacheWrite }: Tokens,
  estimatedCostUsd?: number,
) {
  const record = modelUsage.getStore();
  if (!record) return;
  const tokens = [input, output, cacheRead, cacheWrite];
  if (!tokens.every((n) => Number.isSafeInteger(n) && n >= 0) || !tokens.some(Boolean)) return;
  record({
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(estimatedCostUsd !== undefined && Number.isFinite(estimatedCostUsd) && estimatedCostUsd > 0
      ? { estimatedCostUsd }
      : {}),
  });
}
