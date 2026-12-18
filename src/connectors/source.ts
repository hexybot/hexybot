import { digest } from "../core.ts";
import { requireValue as ok, positiveId } from "../github/rest.ts";
import { id, parse, record, string } from "./http.ts";
import { ticket } from "./ticket.ts";

export function draftSource(value: string, env: NodeJS.ProcessEnv, request: typeof fetch = fetch) {
  const source = env.HEXYBOT_SOURCE || "github";
  if (source === "github") {
    ok(/^[1-9]\d*$/.test(value) && positiveId(Number(value)));
    return Number(value);
  }
  ok(source === "linear" || source === "itsaplan" || source === "trello");
  const requested = id(value);
  const cfg = record(record(parse(string(env.HEXYBOT_TRACKERS)))[source]);
  ok(Array.isArray(cfg.states) && cfg.states.length > 0);
  const states = cfg.states.map(id);
  const config = {
    ...cfg,
    provider: source,
    tokenEnv:
      source === "linear"
        ? "HEXYBOT_LINEAR_READ"
        : source === "itsaplan"
          ? "HEXYBOT_PLAN_READ"
          : "HEXYBOT_TRELLO_READ",
    keyEnv: "HEXYBOT_TRELLO_KEY",
  };
  return {
    label: `${source} ${requested}`,
    async read() {
      let revision = "";
      const t = await ticket(config, { id: requested }, env, request, (state, version) => {
        ok(states.includes(id(state)));
        revision = digest([source, cfg, state, string(version)]);
      });
      ok(revision && t.id === requested);
      return {
        id: digest([revision, t.id, t.title, t.description]),
        title: t.title,
        body: t.description,
      };
    },
  };
}
