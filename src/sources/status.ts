import type { DatabaseSync } from "node:sqlite";
import { digest } from "../core.ts";
import { requireValue as ok } from "../github/rest.ts";

// Only worker outcomes and scoped links belong in a ticket. Keep the same
// wording for mutable comments, final reports and the private QA bridge.
const updates = {
  "capture-required":
    "Visual evidence missing\n\nThe device checks passed without the required screenshot bundle for this change. Promotion and completion are blocked until the configured workflow supplies it.",
  repairing:
    "Back in draft\n\nI’m checking whether I can repair the failed checks or requested changes.",
  merging: "Checks passed\n\nI’m waiting for independent review and repository merge checks.",
  started: "Work started\n\nI’m preparing a draft and checking the reported behavior.",
  blocked:
    "Work blocked\n\nI couldn’t confirm a verified draft. The operator should check the worker summary and any existing PR before retrying.",
  draft:
    "Draft ready for review\n\nThe local check passed. A maintainer should review the diff and confirm required CI before QA.",
  waiting:
    "Waiting for checks\n\nThe pull request is open. QA should wait for the configured workflow checks.",
  failed: "Checks failed\n\nThe PR author should inspect the failed jobs before QA.",
  passed:
    "Ready for QA\n\nConfigured workflow checks passed. The QA team should retest the reported behavior.",
  closed:
    "PR closed without merging\n\nThe ticket owner should decide whether the change is still needed.",
  merged:
    "PR merged\n\nThe QA team should verify the fix in the target environment before closing the ticket.",
  unmapped:
    "Verification blocked\n\nNo workflow matched the changed paths. The operator should review the verification rules.",
  "dispatch-uncertain":
    "Verification blocked\n\nThe operator should confirm the run in GitHub Actions before dispatching again.",
  "dispatch-ref-changed":
    "Verification blocked\n\nThe workflow revision changed. The operator should check the dispatch and revision in GitHub Actions.",
  unavailable:
    "Verification blocked\n\nI couldn’t confirm the current checks. The operator should inspect the PR and workflow runs before QA.",
};

export type TrackerUpdate = keyof typeof updates;

export function trackerText(event: TrackerUpdate, url?: string, evidence: string[] = []) {
  const lines = [`HexyBot · ${updates[event]}`];
  if (url) lines.push(`Pull request · ${url}`);
  return lines.join("\n\n") + verificationEvidence(evidence);
}

export function verificationEvidence(urls: string[]) {
  return urls.length
    ? `\n\nVerification runs and available evidence\n${urls.map((url) => `- ${url}`).join("\n")}`
    : "";
}

export class MissingCommentReceipt extends Error {}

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
  if (row?.fingerprint === fingerprint && typeof row.comment === "string") return;
  await authorize();
  // Once an edit starts the old wording may be gone, even if the reply is lost.
  const comment = row?.comment;
  if (row && comment === null && Number(row.busy_until) <= now) throw new MissingCommentReceipt();
  if (row)
    ok(
      typeof comment === "string" &&
        db
          .prepare(
            "UPDATE source_comments SET busy_until=?,fingerprint=NULL WHERE key=? AND busy_until<=? AND fingerprint IS ?",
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
    // Release the lease, keeping the reservation even if creation was uncertain.
    db.prepare("UPDATE source_comments SET busy_until=0 WHERE key=? AND busy_until=?").run(
      key,
      now + 60000,
    );
    if (comment === undefined) throw new MissingCommentReceipt();
    throw error;
  }
}
