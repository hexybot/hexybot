import { load } from "../commands.ts";
import { object, requireValue as ok } from "../github/rest.ts";
import { gate, readGithub } from "./github.ts";
import { catalog, configure, report, sample } from "./index.ts";
import { localChanges } from "./local.ts";

export async function recipes(args: string[], github: boolean) {
  const [mode, file, ...rest] = args;
  const print = (value: unknown) => console.log(JSON.stringify(value));
  if (mode === "list" && !github && args.length === 1) {
    print(
      Object.entries(catalog).map(([id, { name, description, uses }]) => ({
        id,
        name,
        description,
        uses,
      })),
    );
    return 0;
  }
  const c = configure(load(file));
  const token = process.env.GH_TOKEN ?? "";
  if (mode === "gate") {
    ok(github && rest.length === 2);
    const clear = await gate(c, Number(rest[0]), rest[1] ?? "", token);
    print({ hold: !clear });
    return clear ? 0 : 1;
  }
  async function collect() {
    if (mode === "try") {
      ok(!github && !rest.length);
      return sample(c.repoId);
    }
    if (mode === "scan") {
      ok(!github && rest.length === 2 && c.recipes.every((id) => id === "review" || id === "docs"));
      return {
        repoId: c.repoId,
        ...localChanges(process.cwd(), rest[0] ?? "", rest[1] ?? "", c.recipes.includes("docs")),
      };
    }
    ok(mode === "run" || mode === "record");
    ok(rest.length === 1 || (!rest.length && github));
    if (!github) return load(rest[0]);
    const input = rest.length ? object(load(rest[0])) : { repoId: c.repoId };
    ok(input.repoId === c.repoId);
    const live = await readGithub(c, token);
    // A failed GitHub read cannot fall back to locally supplied GitHub rows.
    const { changes, docs, tests, tickets, errors, commits, partial = [] } = input;
    ok(Array.isArray(partial));
    return {
      changes,
      docs,
      tests,
      tickets,
      errors,
      commits,
      ...live,
      partial: [...partial, ...live.partial],
    };
  }
  if (mode === "notify" || mode === "chat" || mode === "history" || mode === "record") {
    ok(mode === "record" || (!github && rest.length === 1));
    const path = rest.shift();
    ok(path && path !== ":memory:");
    const { DatabaseSync } = await import("node:sqlite");
    const { journal, deliver } = await import("./chat.ts");
    const db = new DatabaseSync(path);
    try {
      const log = journal(db, c);
      if (mode === "history") print(log.history());
      else if (mode === "record") {
        const result = report(c, await collect());
        log.record(result);
        print(result);
        return result.sections.some((s) => s.incomplete) ? 3 : 0;
      } else print({ sent: await deliver(log, mode, process.env) });
      return 0;
    } finally {
      db.close();
    }
  }
  const result = report(c, await collect());
  print(result);
  return result.sections.some((s) => s.incomplete) ? 3 : 0;
}
