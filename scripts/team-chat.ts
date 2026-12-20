import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { limit } from "../src/connectors/http.ts";
import { requireValue as ok } from "../src/github/rest.ts";
import { teamChat } from "../src/team-chat.ts";

process.umask(0o077);
const [file, path] = process.argv.slice(2);
const port = Number(process.env.CHAT_PORT ?? 8490);
ok(file && path && path !== ":memory:" && Number.isInteger(port) && port >= 1024 && port <= 65535);
const db = new DatabaseSync(path, { timeout: 5000 });
const config = JSON.parse(readFileSync(file, "utf8"));
const sourcePath = process.env.CHAT_SOURCE_DB;
const chat = teamChat(
  db,
  config,
  process.env,
  fetch,
  sourcePath
    ? (ticket) => {
        const source = new DatabaseSync(sourcePath, { readOnly: true, timeout: 3000 });
        try {
          const rows = source
            .prepare(`SELECT q.build FROM qa_requests q JOIN source_jobs s USING(key)
    WHERE s.state='published' AND q.organization=? AND q.team=? AND q.project=? AND q.issue=? AND q.scopeHash=? LIMIT 2`)
            .all(ticket.organization, ticket.team, ticket.project, ticket.issue, ticket.scopeHash);
          if (rows.length === 1) return String(rows[0]?.build);
        } finally {
          source.close();
        }
      }
    : undefined,
);
const run = async (poll = false) => {
  try {
    if (poll) await chat.poll();
    else await chat.drain();
  } catch {
    console.error("Team chat processing failed. Inspect the private queue.");
  }
};
createServer({ requestTimeout: 10000 }, async (req, res) => {
  try {
    ok(req.method === "POST" && req.url === `/${config.provider}`);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      ok(size <= limit);
      chunks.push(chunk);
    }
    const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      Buffer.concat(chunks),
    );
    const result = chat.receive(raw, req.headers);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
    void run();
  } catch {
    res.writeHead(400).end();
  }
}).listen(port, "127.0.0.1");
setInterval(() => run(true), 300000);
setInterval(() => run(), 15000);
await run();
