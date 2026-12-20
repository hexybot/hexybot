import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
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
        exec(query: string, ...args: (string | number | null)[]) {
          if (!args.length) {
            db.exec(query);
            return { rowsWritten: 0, toArray: () => [] };
          }
          return { rowsWritten: Number(db.prepare(query).run(...args).changes), toArray: () => [] };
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

test("native intake forwards only fresh, explicitly approved comment identifiers", async () => {
  const received: unknown[] = [];
  const approval = {
    ...payload,
    action: "created",
    issue: { ...payload.issue, state: "open" },
    comment: {
      id: 81,
      user: { id: 5, type: "User" },
      body: `@hexybot approve ${"a".repeat(64)}`,
      created_at: new Date().toISOString(),
    },
  };
  const config = { installation: 123, repoId: 456, repo: "test/example" };
  const env = {
    HEXYBOT_WEBHOOK_SECRET: secret,
    HEXYBOT_ROUTES: JSON.stringify([config]),
    RECEIPTS: {
      getByName(tenant: string) {
        return {
          async fetch(req: Request) {
            received.push([tenant, new URL(req.url).pathname, await req.json()]);
            return new Response(null, { status: 201 });
          },
        };
      },
    },
  };
  const send = (input: unknown = approval) =>
    nativeIntake(signedBody(JSON.stringify(input), secret, "issue_comment"), env);
  assert.equal((await send()).status, 204);
  env.HEXYBOT_ROUTES = JSON.stringify([{ ...config, draft: { owners: [5] } }]);
  assert.equal(
    (await send({ ...approval, comment: { ...approval.comment, user: { id: 9, type: "User" } } }))
      .status,
    204,
  );
  assert.equal(
    (await send({ ...approval, comment: { ...approval.comment, created_at: "2020-01-01" } }))
      .status,
    204,
  );
  assert.equal(
    (await send({ ...approval, issue: { ...approval.issue, pull_request: {} } })).status,
    204,
  );
  assert.equal((await send()).status, 202);
  assert.deepEqual(received, [["123/456", "/draft", { issue: 7, comment: 81 }]]);
});

test("Actions dispatch fences a comment across restarts and ambiguous responses", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-native-dispatch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, "warn", () => {});
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const env = {
    HEXYBOT_APP_ID: "77",
    HEXYBOT_GATEWAY_ACTOR: "test-intake[bot]",
    HEXYBOT_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    HEXYBOT_ROUTES: JSON.stringify([
      { installation: 123, repoId: 456, repo: "test/example", draft: { owners: [5] } },
    ]),
    RECEIPTS: { getByName: () => assert.fail("unexpected nested binding") },
  };
  const sent: unknown[] = [];
  let mode = "normal";
  let recovered = false;
  let failWrite = false;
  let refuseToken = false;
  const request: typeof fetch = async function (this: unknown, input, init) {
    assert.equal(this, undefined);
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(init?.redirect, "error");
    const auth = new Headers(init?.headers).get("authorization");
    if (url.pathname === "/app/installations/123/access_tokens") {
      if (refuseToken) return new Response(null, { status: 403 });
      assert.match(auth ?? "", /^Bearer [^.]+\.[^.]+\.[^.]+$/);
      assert.deepEqual(JSON.parse(String(init?.body)), {
        repository_ids: [456],
        permissions: { actions: "write" },
      });
      return Response.json({ token: "synthetic" }, { status: 201 });
    }
    assert.equal(auth, "Bearer synthetic");
    if (url.pathname === "/installation/token") return new Response(null, { status: 204 });
    if (url.pathname === "/repos/test/example")
      return Response.json({
        id: mode === "different-repo" ? 100 : 456,
        full_name: "test/example",
        default_branch: "main",
      });
    if (url.pathname === "/repos/test/example/actions/workflows/hosted-draft.yml/runs")
      return Response.json({
        workflow_runs: recovered
          ? [
              {
                id: 450,
                event: "workflow_dispatch",
                display_title: "HexyBot gateway approval 84",
                actor: { login: "test-intake[bot]", type: "Bot" },
                created_at: new Date().toISOString(),
              },
            ]
          : [],
      });
    assert.equal(url.pathname, "/repos/test/example/actions/workflows/hosted-draft.yml/dispatches");
    sent.push(JSON.parse(String(init?.body)));
    if (mode === "ambiguous") throw new TypeError("fixture: response lost");
    if (mode === "no-id") return new Response(null, { status: 204 });
    return Response.json({ workflow_run_id: 450 });
  };
  async function dispatch(comment: number) {
    const db = new DatabaseSync(join(dir, "gateway.sqlite"));
    try {
      const store = new ReceiptStore(
        {
          id: { name: "123/456" },
          storage: {
            sql: {
              exec(query, ...bindings) {
                if (!bindings.length) {
                  db.exec(query);
                  return { rowsWritten: 0, toArray: () => [] };
                }
                if (query.startsWith("SELECT"))
                  return { rowsWritten: 0, toArray: () => db.prepare(query).all(...bindings) };
                if (failWrite && query.startsWith("UPDATE draft_dispatches")) {
                  failWrite = false;
                  throw new Error("fixture: local write failure");
                }
                return {
                  rowsWritten: Number(db.prepare(query).run(...bindings).changes),
                  toArray: () => [],
                };
              },
            },
          },
        },
        env,
        request,
      );
      return (
        await store.fetch(
          new Request("https://receipt.internal/draft", {
            method: "POST",
            body: JSON.stringify({ issue: 7, comment }),
          }),
        )
      ).status;
    } finally {
      db.close();
    }
  }
  assert.equal(await dispatch(81), 201);
  assert.equal(await dispatch(81), 204);
  mode = "ambiguous";
  assert.equal(await dispatch(82), 503);
  assert.equal(await dispatch(82), 503);
  mode = "no-id";
  assert.equal(await dispatch(83), 201);
  assert.equal(await dispatch(83), 204);
  mode = "normal";
  failWrite = true;
  assert.equal(await dispatch(84), 503);
  recovered = true;
  assert.equal(await dispatch(84), 204);
  assert.equal(await dispatch(84), 204);
  mode = "different-repo";
  assert.equal(await dispatch(85), 503);
  mode = "normal";
  refuseToken = true;
  assert.equal(await dispatch(85), 503);
  refuseToken = false;
  assert.equal(await dispatch(85), 201);
  assert.deepEqual(
    sent,
    [81, 82, 83, 84, 85].map((id) => ({
      ref: "refs/heads/main",
      inputs: { issue: "7", gateway_comment: String(id) },
    })),
  );
});

test("opt-in PR inbox isolates tenants and retains unacknowledged events across retries", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = {
    exec(query: string, ...args: (string | number | null)[]) {
      if (!args.length) {
        db.exec(query);
        return { rowsWritten: 0, toArray: () => [] };
      }
      const stmt = db.prepare(query);
      if (query.startsWith("SELECT")) return { rowsWritten: 0, toArray: () => stmt.all(...args) };
      return { rowsWritten: Number(stmt.run(...args).changes), toArray: () => [] };
    },
  };
  let alarm = 0;
  const store = new ReceiptStore({
    storage: {
      sql,
      async setAlarm(time: number) {
        alarm = time;
      },
    },
  });
  const key = "a".repeat(64);
  const route = { installation: 123, repoId: 456, repo: "test/example" };
  const env = {
    HEXYBOT_WEBHOOK_SECRET: secret,
    HEXYBOT_ROUTES: JSON.stringify([route]),
    RECEIPTS: {
      getByName(name: string) {
        assert.equal(name, "123/456");
        return store;
      },
    },
  };
  const send = (event: string, data: unknown) =>
    nativeIntake(signedBody(JSON.stringify(data), secret, event), env);
  const read = (token = key, ack: string[] = [], timers: number[][] = []) =>
    nativeIntake(
      new Request("https://fixture.example/inbox/123/456", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ ack, timers }),
      }),
      env,
    );
  const { issue, ...base } = payload;
  const pr = {
    ...base,
    pull_request: { ...issue, head: { repo: { id: 456 } }, base: { repo: { id: 456 } } },
  };
  assert.equal((await send("pull_request", pr)).status, 204);
  env.HEXYBOT_ROUTES = JSON.stringify([
    { ...route, inboxKey: key },
    { ...route, repoId: 457, repo: "test/other", inboxKey: "b".repeat(64) },
  ]);
  assert.equal((await read("b".repeat(64))).status, 401);
  assert.equal(
    (
      await send("pull_request", {
        ...pr,
        pull_request: { ...pr.pull_request, head: { repo: { id: 457 } } },
      })
    ).status,
    204,
  );
  assert.equal((await send("pull_request", pr)).status, 202);
  assert.equal((await send("pull_request", pr)).status, 204);
  const rows = (await (await read()).json()) as { hash: string; pr: number }[];
  assert.deepEqual(rows, [
    { pr: 7, hash: createHash("sha256").update(JSON.stringify(pr)).digest("hex") },
  ]);
  assert.deepEqual(await (await read()).json(), rows);
  assert.equal((await send("pull_request_review", { ...pr, action: "submitted" })).status, 202);
  const pending = (await (
    await read(
      key,
      rows.map((x) => x.hash),
    )
  ).json()) as { hash: string }[];
  assert.equal(pending.length, 1);
  assert.equal((await send("pull_request", pr)).status, 204);
  assert.deepEqual(
    await (
      await read(
        key,
        pending.map((x) => x.hash),
      )
    ).json(),
    [],
  );
  assert.equal((await read(key, [], [[7, -1]])).status, 400);
  assert.deepEqual(await (await read(key, [], [[7, Date.now() + 60000]])).json(), []);
  assert.ok(alarm > Date.now());
  db.prepare("UPDATE pr_timers SET due=?").run(Date.now() - 1);
  await store.alarm();
  assert.equal(db.prepare("SELECT * FROM pr_timers").get(), undefined);
  const due = (await (await read()).json()) as {
    pr: number;
    hash: string;
  }[];
  assert.equal(due.length, 1);
  assert.equal(due[0]?.pr, 7);
  assert.deepEqual(await (await read()).json(), due);
  assert.deepEqual(
    await (
      await read(
        key,
        due.map((x) => x.hash),
      )
    ).json(),
    [],
  );
  assert.equal(
    (
      await send("check_run", {
        ...base,
        action: "completed",
        check_run: { pull_requests: [{ number: 7 }] },
      })
    ).status,
    202,
  );
  assert.equal(
    (
      await send("issue_comment", {
        ...base,
        action: "created",
        issue: { ...issue, pull_request: {} },
      })
    ).status,
    202,
  );
  assert.equal(
    (await send("pull_request_review_comment", { ...pr, action: "created" })).status,
    202,
  );
  assert.equal(
    (await send("pull_request_review_thread", { ...pr, action: "resolved" })).status,
    202,
  );
  assert.equal(((await (await read()).json()) as unknown[]).length, 4);
});
