import { z } from "zod";

export class GatewayConfigError extends Error {}

function integerSetting(name: string, raw: string | undefined, fallback: number, max: number) {
  const value = raw === undefined ? fallback : /^\d+$/.test(raw) ? Number(raw) : NaN;
  const result = z.number().int().min(1).max(max).safeParse(value);
  if (!result.success)
    throw new GatewayConfigError(`Invalid ${name}. Expected an integer from 1 to ${max}.`);
  return result.data;
}

export function gatewayConfig(env: NodeJS.ProcessEnv, defaultWorkers: number) {
  return {
    port: integerSetting("HEXYBOT_PORT", env.HEXYBOT_PORT, 8484, 65535),
    workers: integerSetting("HEXYBOT_WORKERS", env.HEXYBOT_WORKERS, defaultWorkers, 32),
  };
}
