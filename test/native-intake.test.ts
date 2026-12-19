import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { nativeIntake, ReceiptStore } from "../src/native-intake.ts";

const secret = "synthetic-webhook-key".repeat(3);
const payload = {
  action: "opened",
  installation: { id: 123 },
  repository: { id: 456, full_name: "test/example" },
  issue: { number: 7, body: "private fixture sentinel" },
};
function delivery(input = payload, key = secret, event = "issues") {
  const body = JSON.stringify(input);
  return new Request("https://fixture.example/github", {
    method: "POST",
    headers: {
      "x-github-event": event,
      "x-hub-signature-256": `sha256=${createHmac("sha256", key).update(body).digest("hex")}`,
    },
    body,
  });
}

test("native intake checks signatures and scope before writing minimized receipts", async () => {
  const received: unknown[] = [];
  const env = {
    HEXYBOT_WEBHOOK_SECRET: secret,
    HEXYBOT_ROUTES: JSON.stringify([{ installation: 123, repoId: 456, repo: "test/example" }]),
    RECEIPTS: {
      getByName(tenant: string) {
        return {
          async fetch(req: Request) {
            received.push([tenant, await req.json()]);
            return new Response(null, { status: 201 });
          },
        };
      },
    },
  };
  assert.equal((await nativeIntake(delivery(payload, "wrong"), env)).status, 401);
  assert.equal(
    (await nativeIntake(delivery({ ...payload, installation: { id: 999 } }), env)).status,
    204,
  );
  assert.equal((await nativeIntake(delivery({ ...payload, action: "deleted" }), env)).status, 204);
  assert.deepEqual(received, []);
  assert.equal((await nativeIntake(delivery(), env)).status, 202);
  assert.match(JSON.stringify(received), /123\/456/);
  assert.doesNotMatch(JSON.stringify(received), /private fixture sentinel/);
});

test("SQLite receipt storage deduplicates repeated deliveries after reopening the store", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const sql = {
      exec(query: string, ...args: (string | number)[]) {
        if (!args.length) {
          db.exec(query);
          return { rowsWritten: 0 };
        }
        return { rowsWritten: Number(db.prepare(query).run(...args).changes) };
      },
    };
    const send = (store: ReceiptStore) =>
      store.fetch(
        new Request("https://receipt.internal/", {
          method: "POST",
          body: JSON.stringify({ hash: "a".repeat(64), issue: 7, action: "opened" }),
        }),
      );
    assert.equal((await send(new ReceiptStore({ storage: { sql } }))).status, 201);
    assert.equal((await send(new ReceiptStore({ storage: { sql } }))).status, 204);
    assert.equal(db.prepare("SELECT count(*) count FROM receipts").get()?.count, 1);
  } finally {
    db.close();
  }
});
