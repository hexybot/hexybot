import { object, requireValue as ok } from "../github/rest.ts";
import type { Usage } from "../review.ts";
import type { Queue } from "./queue.ts";

export function tokenRates(json?: string) {
  const rates = new Map<string, { input: number; output: number }>();
  for (const [name, value] of Object.entries(object(JSON.parse(json ?? "{}")))) {
    const { input, output } = object(value);
    ok(
      /^(openai|command-code|pi\/[a-z-]+|codex|oauth\/[a-z-]+)\/[\w~][\w./:~-]{0,127}$/.test(
        name,
      ) &&
        typeof input === "number" &&
        typeof output === "number" &&
        [input, output].every((n) => Number.isFinite(n) && n >= 0 && n <= 10000),
    );
    rates.set(name, { input, output });
  }
  return rates;
}
export function accounting(q: Queue, json?: string): Usage {
  const rates = tokenRates(json);
  return (route, input, output) => {
    const model = `${route.provider}/${route.model}`,
      rate = rates.get(model);
    const estimated = rate ? (input * rate.input + output * rate.output) / 1e6 : 0;
    q.db
      .prepare(`INSERT INTO usage VALUES (?,date('now'),?,?,?,1,?,?)
 ON CONFLICT(tenant,day,model) DO UPDATE SET
 input=input+excluded.input,output=output+excluded.output,
 calls=calls+1,priced=priced+excluded.priced,estimate=estimate+excluded.estimate`)
      .run(q.p.tenant, model, input, output, rate ? 1 : 0, estimated);
  };
}
