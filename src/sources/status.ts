import type { DatabaseSync } from "node:sqlite";
import { digest } from "../core.ts";
import { requireValue as ok } from "../github/rest.ts";

// Never search ticket text for a marker: only edit a receipt we created.
// Leave an ambiguous create reserved until an operator reconciles it.
export async function updateStatus(
  db: DatabaseSync,
  key: string,
  body: string,
  now: number,
  authorize: () => Promise<void>,
  send: (comment?: string) => Promise<string>,
) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS source_comments(key TEXT PRIMARY KEY, comment TEXT, fingerprint TEXT, busy_until INTEGER)",
  );
  const fingerprint = digest(body);
  const row = db.prepare("SELECT * FROM source_comments WHERE key=?").get(key);
  if (row?.fingerprint === fingerprint) return;
  await authorize();
  const comment = row?.comment;
  if (row)
    ok(
      typeof comment === "string" &&
        db
          .prepare(
            "UPDATE source_comments SET busy_until=? WHERE key=? AND busy_until<=? AND fingerprint IS ?",
          )
          .run(now + 60000, key, now, row.fingerprint ?? null).changes,
    );
  else
    ok(
      db
        .prepare("INSERT OR IGNORE INTO source_comments(key,busy_until) VALUES(?,?)")
        .run(key, now + 60000).changes,
    );
  try {
    const receipt = await send(typeof comment === "string" ? comment : undefined);
    ok(
      db
        .prepare(
          "UPDATE source_comments SET comment=?,fingerprint=?,busy_until=0 WHERE key=? AND busy_until=?",
        )
        .run(receipt, fingerprint, key, now + 60000).changes,
    );
  } catch (error) {
    if (comment)
      db.prepare("UPDATE source_comments SET busy_until=0 WHERE key=? AND busy_until=?").run(
        key,
        now + 60000,
      );
    throw error;
  }
}
