import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { syncPulls } from "../src/pr-inbox.ts";

process.umask(0o077);
try {
  const [, , file, path] = process.argv;
  if (!file || !path || path === ":memory:") throw Error();
  const policy = JSON.parse(readFileSync(file, "utf8"));
  const db = new DatabaseSync(path);
  try {
    const result = await syncPulls(
      db,
      policy,
      process.env.HEXYBOT_INBOX_KEY ?? "",
      process.env.HEXYBOT_SOURCE_READ ?? "",
    );
    console.log(JSON.stringify(result));
    if (result.some((x) => x.step === "unavailable")) process.exitCode = 1;
  } finally {
    db.close();
  }
} catch {
  console.error("PR inbox unavailable. Check route, storage and read access.");
  process.exitCode = 1;
}
