import { parse } from "yaml";

function mapping(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}
export function inspectWorkflow(text: string) {
  try {
    if (Buffer.byteLength(text) > 256 * 1024) return null;
    const doc: unknown = parse(text, { maxAliasCount: 0, logLevel: "silent" });
    if (!mapping(doc) || !mapping(doc.jobs)) return null;
    const on = doc.on;
    const events = mapping(on) ? Object.keys(on) : Array.isArray(on) ? on : [on];
    if (!events.length || !events.every((x) => typeof x === "string" && /^[a-z_]+$/.test(x)))
      return null;
    const dispatch = mapping(on) ? on.workflow_dispatch : null;
    const input =
      mapping(dispatch) && mapping(dispatch.inputs) ? dispatch.inputs.candidate_sha : null;
    const jobs = [];
    let sensitive = /\bsecrets\s*[.[]|\bwrite(-all)?\b|\binherit\b/i.test(text);
    for (const [id, job] of Object.entries(doc.jobs)) {
      if (!mapping(job) || !/^[A-Za-z_][\w-]*$/.test(id)) return null;
      sensitive ||= "environment" in job || "uses" in job;
      const runs = job["runs-on"];
      const runners = (Array.isArray(runs) ? runs : [runs]).map((x) =>
        typeof x === "string" && /^[\w.-]{1,80}$/.test(x) ? x : "dynamic",
      );
      jobs.push({ id, runners });
    }
    return {
      events,
      candidateInput: mapping(input) && input.required === true && input.type === "string",
      sensitive,
      jobs,
    };
  } catch {
    return null;
  }
}
