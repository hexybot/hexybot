import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { limit } from "../src/connectors/http.ts";
import { requireValue as ok } from "../src/github/rest.ts";
import { wake } from "../src/sources/wake.ts";
import { reconcile } from "../src/sources/worker.ts";
import { chatAccepted } from "../src/team-chat.ts";

process.umask(0o077);
const [file, path, mode] = process.argv.slice(2);
ok(file && path && (!mode || mode === "--serve" || mode === "--observe"));
const serving = mode === "--serve";
const port = Number(process.env.HEXYBOT_SOURCE_PORT ?? 8485);
if (serving) ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
const db = new DatabaseSync(mode === "--observe" ? ":memory:" : path, { timeout: 5000 });
let running = false,
  pending = false;
async function run(scheduled = false) {
  if (running) {
    pending = true;
    return;
  }
  running = true;
  try {
    const read = () => readFileSync(file as string, "utf8");
    const raw = read();
    const policy = JSON.parse(raw);
    if (mode === "--observe") policy.coordination = { ...policy.coordination, mode: "observe" };
    const summary = await reconcile(policy, db, {
      scheduled,
      acceptance: (ticket) => {
        const { HEXYBOT_CHAT_CONFIG: config, HEXYBOT_CHAT_DB: database } = process.env;
        ok(config && database);
        const chat = new DatabaseSync(database, { readOnly: true, timeout: 3000 });
        try {
          return chatAccepted(chat, JSON.parse(readFileSync(config, "utf8")), ticket);
        } finally {
          chat.close();
        }
      },
      env: process.env,
      request: fetch,
      current: () => read() === raw,
    });
    console.log(JSON.stringify(summary));
    if (
      !serving &&
      summary.some((x) =>
        [
          "ownership-unavailable",
          "mirror-conflict",
          "owner-notification-uncertain",
          "verification-blocked",
          "verification-dispatch-uncertain",
          "verification-failed",
          "verification-unmapped",
          "invalid-acceptance-policy",
          "blocked",
          "unavailable-or-incomplete",
          "history-incomplete",
          "repair-uncertain",
          "review-uncertain",
          "cancel-blocked",
          "completion-blocked",
          "repair-blocked",
          "repair-ambiguous",
          "repair-held",
          "repair-retryable",
          "report-failed",
          "report-pending",
          "report-blocked",
          "status-unconfirmed",
          "attempt-limit",
        ].includes(x.action),
      )
    )
      process.exitCode = 1;
  } catch {
    console.error("Source reconciliation failed. Check policy, state and credentials.");
    if (!serving) process.exitCode = 1;
  } finally {
    running = false;
    if (pending) {
      pending = false;
      void run();
    }
  }
}
if (serving) {
  db.exec("CREATE TABLE IF NOT EXISTS wakes(signature TEXT PRIMARY KEY,expires INTEGER)");
  createServer(async (req, res) => {
    try {
      ok(req.method === "POST" && req.url);
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const part of req) {
        bytes += part.length;
        ok(bytes <= limit);
        chunks.push(part);
      }
      const signature = wake(req.url.slice(1), Buffer.concat(chunks), req.headers, process.env);
      db.prepare("DELETE FROM wakes WHERE expires<?").run(Date.now());
      const fresh = db
        .prepare("INSERT OR IGNORE INTO wakes VALUES(?,?)")
        .run(signature, Date.now() + 180000).changes;
      res.writeHead(202).end();
      if (fresh) void run();
    } catch {
      res.writeHead(400).end();
    }
  }).listen(port, "127.0.0.1");
  setInterval(() => run(true), 900000);
}
await run();
if (!serving) db.close();
