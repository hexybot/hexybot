import { load } from "./commands.ts";
import { committedFiles } from "./local/staged.ts";
import { analyze } from "./quality/index.ts";
import { compare, history, markdown, policy, publish, type Report, scan } from "./recommend.ts";

export async function recommend(args: string[], write: boolean, json: boolean) {
  const [mode, file, target, arg, id] = args;
  if (!target || write !== (mode === "issue")) return 2;
  const c = policy(load(file));
  function print(r: Report) {
    console.log(json ? JSON.stringify(r) : markdown(r));
    return 0;
  }
  if (mode === "scan" && args.length <= 4) {
    const report = scan(c, target);
    if (!arg) return print(report);
    const result = compare(scan(c, arg), report);
    const diff = await analyze(committedFiles(process.cwd(), arg, target));
    if (!diff.coverage.complete) result.gaps.push("Incomplete diff coverage.");
    for (const f of diff.findings) {
      if (/^[a-zA-Z0-9_./-]+$/.test(f.path))
        result.findings.push(`${f.path}:${f.line} · ${f.title}. ${f.suggestion}`);
      else result.gaps.push("Finding location omitted.");
    }
    return print(result);
  }
  if (
    !mode ||
    !["observe", "record", "weekly", "dismiss", "snooze", "restore", "issue"].includes(mode) ||
    args.length !== (mode === "weekly" ? 3 : write ? 5 : 4) ||
    target === ":memory:"
  )
    return 2;
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(target);
  try {
    const log = history(db, c);
    if (mode === "weekly") return print(log.weekly());
    if (!arg) return 2;
    if (mode === "observe") {
      console.log(JSON.stringify(log.observe(load(arg))));
      return 0;
    }
    if (mode === "record") return print(log.record(scan(log.withEvents(), arg)));
    if (mode === "issue" && id) {
      const number = await publish(
        log,
        scan(log.withEvents(), arg),
        id,
        process.env.GH_TOKEN ?? "",
      );
      console.log(
        JSON.stringify({
          number,
          next: "Review the issue and request triage before approving a draft.",
        }),
      );
      return 0;
    }
    if (mode === "dismiss" || mode === "snooze" || mode === "restore")
      return print(log.decide(arg, mode));
    return 2;
  } finally {
    db.close();
  }
}
