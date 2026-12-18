import { object, requireValue as ok, positiveId } from "../github/rest.ts";

const settings = {
  maxPlans: [25, 1000],
  maxSteps: [100, 5000],
  stepsPerPlan: [32, 256],
  incomingRules: [32, 1000],
  destinations: [8, 64],
  workers: [1, 32],
  activeSeconds: [300, 86400],
  idleSeconds: [3600, 604800],
  readsPerHour: [3000, 100000],
  writesPerDay: [500, 100000],
  modelMicrosPerDay: [0, 1000000000000],
  callMicros: [0, 1000000000],
} as const;
export function limits(input: unknown = {}) {
  const raw = object(input);
  ok(Object.keys(raw).every((k) => Object.hasOwn(settings, k) || k === "templates"));
  const values = {} as Record<keyof typeof settings, number>;
  for (const key of Object.keys(settings) as (keyof typeof settings)[]) {
    const [fallback, max] = settings[key],
      value = raw[key];
    if (value === undefined) values[key] = fallback;
    else {
      ok(positiveId(value) && value <= max);
      values[key] = value;
    }
  }
  ok(
    values.activeSeconds >= 30 &&
      values.idleSeconds >= values.activeSeconds &&
      Boolean(values.modelMicrosPerDay) === Boolean(values.callMicros) &&
      values.callMicros <= values.modelMicrosPerDay,
  );
  return values;
}
export type Limits = ReturnType<typeof limits>;
