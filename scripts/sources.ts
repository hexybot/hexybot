import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { limit } from "../src/connectors/http.ts";
import { requireValue as ok } from "../src/github/rest.ts";
import { wake } from "../src/sources/wake.ts";
import { reconcile } from "../src/sources/worker.ts";

process.umask(0o077);
const [file, path, mode] = process.argv.slice(2);
ok(file && path && (!mode || mode === "--serve"));
const db = new DatabaseSync(path, { timeout: 5000 });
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
    const summary = await reconcile(JSON.parse(raw), db, {
      scheduled,
      env: process.env,
      request: fetch,
      current: () => read() === raw,
    });
    console.log(JSON.stringify(summary));
    if (
      !mode &&
      summary.some((x) =>
        [
          "ownership-unavailable",
          "owner-notification-uncertain",
          "verification-blocked",
          "verification-dispatch-uncertain",
          "verification-failed",
          "verification-unmapped",
          "blocked",
          "unavailable-or-incomplete",
          "report-failed",
          "report-pending",
          "report-blocked",
          "attempt-limit",
        ].includes(x.action),
      )
    )
      process.exitCode = 1;
  } catch {
    console.error("Source reconciliation failed. Check policy, state and credentials.");
    if (!mode) process.exitCode = 1;
  } finally {
    running = false;
    if (pending) {
      pending = false;
      void run();
    }
  }
}
if (mode) {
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
  }).listen(8485, "127.0.0.1");
  setInterval(() => run(true), 900000);
}
await run();
if (!mode) db.close();
