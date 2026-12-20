import { cards } from "../decision.ts";
import { object, requireValue as ok } from "../github/rest.ts";
import { select } from "../profiles.ts";
import { TransientRequestError } from "../transient.ts";
import type { GatewayProfile } from "./models.ts";

type Window = { zone: string; start: string; end: string };
export class Deferred extends TransientRequestError {
  constructor(at: number) {
    super("Waiting for model availability.", at);
  }
}

export function nextOpen(window: Window | undefined, now: number) {
  if (!window || typeof window !== "object") return now;
  const { zone, start, end } = window;
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const allowed = (at: number) => {
    const time = clock.format(at);
    return start < end ? time >= start && time < end : time >= start || time < end;
  };
  if (allowed(now)) return now;
  // Walk real minutes so missing and repeated local hours follow the zone rules.
  const minute = now - (now % 60000);
  for (let i = 1; i <= 26 * 60; i++) if (allowed(minute + i * 60000)) return minute + i * 60000;
  return now + 86400000;
}

export function routingPolicy(raw: unknown, profiles: Map<string, GatewayProfile>) {
  const r = object(raw);
  ok(
    Object.keys(r).every((k) =>
      [
        "windows",
        "fallbacks",
        "included",
        "allowPaidFallback",
        "reserveRequests",
        "dailyUsd",
        "monthlyUsd",
        "taskUsd",
        "checkBalance",
        "learn",
        "cards",
      ].includes(k),
    ),
  );
  const get = (name: unknown) => select(profiles, name);
  const windows = Object.fromEntries(
    Object.entries(object(r.windows === undefined ? {} : r.windows)).map(([name, value]) => {
      get(name);
      const w = object(value);
      const { zone, start, end } = w;
      const time = (s: unknown): s is string =>
        typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
      ok(
        Object.keys(w).length === 3 &&
          typeof zone === "string" &&
          zone.length <= 80 &&
          time(start) &&
          time(end) &&
          start !== end,
      );
      new Intl.DateTimeFormat("en", { timeZone: zone });
      return [name, { zone, start, end }] as const;
    }),
  );
  const flag = (value: unknown) => {
    ok(value === undefined || typeof value === "boolean");
    return value === true;
  };
  const allowPaidFallback = flag(r.allowPaidFallback);
  const included = r.included === undefined ? [] : r.included;
  ok(
    Array.isArray(included) &&
      included.every((name) => typeof name === "string" && get(name)) &&
      new Set(included).size === included.length,
  );
  const fallbacks = Object.fromEntries(
    Object.entries(object(r.fallbacks === undefined ? {} : r.fallbacks)).map(([name, list]) => {
      ok(
        !("agent" in get(name)) &&
          Array.isArray(list) &&
          list.length > 0 &&
          list.length <= 3 &&
          new Set([name, ...list]).size === list.length + 1,
      );
      return [
        name,
        list.map((n) => {
          const profile = get(n);
          ok(!("agent" in profile) && (allowPaidFallback || included.includes(n)));
          return profile;
        }),
      ] as const;
    }),
  );
  function limit(value: unknown) {
    if (value === undefined) return undefined;
    ok(typeof value === "number" && value >= 0 && value <= 1e6);
    return Math.floor(value * 1e6);
  }
  const reserve = r.reserveRequests === undefined ? 0 : r.reserveRequests;
  ok(
    typeof reserve === "number" && Number.isInteger(reserve) && reserve >= 0 && reserve <= 1000000,
  );
  return {
    windows,
    fallbacks,
    included: included as string[],
    allowPaidFallback,
    reserve,
    day: limit(r.dailyUsd),
    month: limit(r.monthlyUsd),
    task: limit(r.taskUsd),
    checkBalance: flag(r.checkBalance),
    learn: flag(r.learn),
    ...(r.cards !== undefined ? { cards: cards(r.cards, profiles, false) } : {}),
  };
}
