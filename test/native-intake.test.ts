import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  return signedBody(JSON.stringify(input), key, event);
}
function signedBody(body: string, key = secret, event = "issues") {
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
  assert.deepEqual(received, [
    [
      "123/456",
      {
        issue: 7,
        action: "opened",
        hash: createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
      },
    ],
  ]);
  assert.equal((await nativeIntake(signedBody("{"), env)).status, 400);
  assert.equal((await nativeIntake(signedBody("x".repeat(1048577)), env)).status, 413);
});

test("receipt deduplication survives closing and reopening SQLite", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-native-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "receipts.sqlite");
  async function send() {
    const db = new DatabaseSync(file);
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
      const store = new ReceiptStore({ storage: { sql } });
      return (
        await store.fetch(
          new Request("https://receipt.internal/", {
            method: "POST",
            body: JSON.stringify({ hash: "a".repeat(64), issue: 7, action: "opened" }),
          }),
        )
      ).status;
    } finally {
      db.close();
    }
  }
  assert.equal(await send(), 201);
  assert.equal(await send(), 204);
});

test("authorized delivery failures report their stage without exposing input", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const env = {
    HEXYBOT_WEBHOOK_SECRET: secret,
    HEXYBOT_ROUTES: undefined as string | undefined,
    RECEIPTS: {
      getByName() {
        return {
          async fetch(): Promise<Response> {
            throw new Error("private fixture sentinel");
          },
        };
      },
    },
  };
  assert.equal((await nativeIntake(delivery(), env)).status, 503);
  env.HEXYBOT_ROUTES = "[]";
  assert.equal((await nativeIntake(delivery(), env)).status, 503);
  env.HEXYBOT_ROUTES = "private fixture sentinel";
  assert.equal((await nativeIntake(delivery(), env)).status, 503);
  env.HEXYBOT_ROUTES = JSON.stringify([{ installation: 123, repoId: 456, repo: "test/example" }]);
  assert.equal((await nativeIntake(delivery(), env)).status, 503);
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [
      ["Native intake route configuration is invalid."],
      ["Native intake route configuration is invalid."],
      ["Native intake route configuration is invalid."],
      ["Native intake receipt storage failed."],
    ],
  );
});
