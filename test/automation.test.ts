import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dashboard, githubAdmin } from "../src/automation/dashboard.ts";
import { policy } from "../src/automation/policy.ts";
import { Queue } from "../src/automation/queue.ts";
import { gitHash } from "../src/drafts/tree.ts";
import { TransientRequestError } from "../src/transient.ts";

const config = {
  repo: "org/repo",
  repoId: 7,
  installation: 3,
  owners: [14],
  mode: "triage",
  maxCalls: 1,
  enabled: true,
};
test("strict installation policies reject scope expansion and missing limits", () => {
  for (const invalid of [
    {},
    { ...config, owners: [] },
    { ...config, maxCalls: 0 },
    { ...config, mode: "automatic" },
    { ...config, x: true },
  ])
    assert.throws(() => policy(invalid));
  assert.equal(policy(config).revision, policy({ ...config }).revision);
});
test("standard issue types and ownership holds cannot start automatic drafts", () => {
  const automatic = {
    ...config,
    mode: "automatic",
    paths: ["src/math.js"],
    check: ["node", "--test"],
    image: `node@sha256:${"a".repeat(64)}`,
  };
  assert.doesNotThrow(() => policy({ ...automatic, autoLabel: "small-fix" }));
  for (const autoLabel of ["bug", "enhancement", "question", "hexybot:watch", "hexybot:stop"])
    assert.throws(() => policy({ ...automatic, autoLabel }));
});
test("queues scope duplicates, reservations, leases and signed decisions across restarts", () => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-state-"));
  const p = policy(config),
    other = policy({ ...config, repoId: 8, repo: "org/project", installation: 4 });
  const open = (profile = p) => new Queue(join(dir, "state.sqlite"), profile, "x".repeat(40));
  const q = open(),
    alt = open(other);
  try {
    const id = q.enqueue("triage", { number: 123 }, "one");
    assert.equal(q.enqueue("triage", { number: 123 }, "one"), id);
    assert.equal(alt.get(id), undefined);
    const ref = q.sign(id);
    assert.equal(q.verify(ref), id);
    assert.throws(() => alt.verify(ref));
    const job = q.claim();
    assert.ok(job);
    assert.equal(q.claim(), undefined);
    q.reserve(job);
    assert.throws(() => q.reserve(job));
    q.finish(job, "waiting", { number: 123 });
    assert.throws(() => q.finish(job, "done", {}));
    const fresh = open();
    try {
      assert.equal(fresh.get(id)?.status, "waiting");
      fresh.cancel(id);
      assert.equal(q.get(id)?.status, "cancelled");
      assert.throws(() => fresh.retry(id));
      assert.equal(alt.cost(), 0);
      assert.equal(q.cost(), 1);
    } finally {
      fresh.close();
    }
  } finally {
    q.close();
    alt.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

import { createHmac } from "node:crypto";
import { receive, work } from "../src/automation/service.ts";

function setup(
  t: import("node:test").TestContext,
  mode = "approval",
  codeOwners = false,
  team = false,
  routed = false,
  context = false,
  security = false,
  scanner = false,
  planCheckbox = false,
  overrides: Record<string, unknown> = {},
) {
  const p = policy({
    ...config,
    mode,
    publicIntake: !security,
    ...(planCheckbox ? { planCheckbox } : {}),
    ...(scanner
      ? {
          codeFix: {
            alert: 42,
            base: "a".repeat(40),
            tool: "Example",
            rule: "safe-mode",
            path: "src/math.js",
            line: 1,
            from: "const safe = false;",
            to: "const safe = true;",
          },
        }
      : security
        ? {
            securityUpdate: {
              alert: 42,
              base: "a".repeat(40),
              name: "fixture",
              from: "1.0.0",
              to: "1.0.1",
            },
          }
        : {}),
    ...(context ? { contextPaths: ["src/math.js"] } : {}),
    codeOwners,
    maxCalls: team ? 5 : 3,
    ...(routed ? { routes: { fix: "default" } } : {}),
    ...(team
      ? {
          draftWorkers: ["edge"],
          profiles: {
            edge: { provider: "command-code", model: "mock", secret: "HEXYBOT_MODEL_KEY" },
          },
        }
      : {}),
    paths: security && !scanner ? ["package.json"] : ["src/math.js"],
    image: `node@sha256:${"a".repeat(64)}`,
    check: ["node", "--test"],
    notify: "webhook",
    autoLabel: "small",
    ...overrides,
  });
  const dir = mkdtempSync(join(tmpdir(), "hex-flow-"));
  const q = new Queue(join(dir, "store"), p, "a".repeat(36));
  t.after(() => {
    q.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const user = { id: 14, login: "maintainer", type: "User" };
  const issue = {
    assignees: [] as { id: number }[],
    id: 99,
    number: 5,
    title: "Handle missing value",
    body: "Return null for missing values",
    state: "open",
    labels: [{ name: "small" }],
    user,
  };
  const repository = {
    owner: { id: 12 },
    private: security,
    id: 7,
    full_name: "org/repo",
    default_branch: "main",
  };
  const comment = {
    id: 123,
    user,
    body: "",
    issue_url: "https://api.github.com/repos/org/repo/issues/5",
  };
  const secret = "b".repeat(36);
  const sentComments: Record<string, unknown> = {};
  const send = (isCommand = false, bad = false) => {
    if (planCheckbox && isCommand) sentComments[`/issues/comments/${comment.id}`] = { ...comment };
    const body = Buffer.from(
      JSON.stringify({
        installation: { id: 3 },
        repository,
        issue,
        action: isCommand ? "created" : "opened",
        ...(isCommand ? { comment } : {}),
      }),
    );
    const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
    return receive(q, isCommand ? "issue_comment" : "issues", body, bad ? "" : signature, secret);
  };
  const planComment = {
    id: 7,
    user: { id: 111, type: "Bot" },
    performed_via_github_app: { id: 11 },
    issue_url: comment.issue_url,
    created_at: new Date().toISOString(),
    body: "",
  };
  const edit = (body: string, sender = user) => {
    const previous = planComment.body;
    planComment.body = body;
    const payload = Buffer.from(
      JSON.stringify({
        installation: { id: 3 },
        repository,
        issue,
        action: "edited",
        sender,
        comment: planComment,
        changes: { body: { from: previous } },
      }),
    );
    const signature = "sha256=" + createHmac("sha256", secret).update(payload).digest("hex");
    return receive(q, "issue_comment", payload, signature, secret);
  };
  const calls = {
    messages: [] as string[],
    reactions: [] as string[],
    failCleanup: false,
    retryAt: 0,
    notices: [] as string[],
    drafts: 0,
    interrupt: false,
    branchExists: false,
    interruptedId: "",
    resumed: "",
    goal: "",
    permission: "admin",
    answer: "accept",
    changed: false,
    alertOpen: true,
    prHead: "a".repeat(40),
    prApp: undefined as number | undefined,
    botAccount: "",
    prBranch: "topic",
    fork: false,
    notifyOk: true,
    owners: "* @maintainer",
    choices: undefined as string[] | undefined,
    message: "Add a missing value test.",
    followUp: undefined as unknown,
    ticketReads: 0,
    ticketId: "ticket-fixture",
    failQuestionPublication: false,
  };
  const request: typeof fetch = async (url, init) => {
    const path = String(url).replace("https://api.github.com/repos/org/repo", "");
    if (path.includes("/reactions")) {
      calls.reactions.push(init?.method + " " + path);
      if (calls.failCleanup && init?.method === "DELETE") throw Error("Reaction unavailable");
      return init?.method === "POST"
        ? Response.json({ id: 64, content: "eyes" }, { status: 201 })
        : new Response(null, { status: 204 });
    }
    if (path === "https://api.linear.app/graphql") {
      calls.ticketReads++;
      return Response.json({
        data: {
          organization: { id: "workspace" },
          issue: {
            id: calls.ticketId,
            title: "Duplicate rows",
            description: "Two rows share a timestamp.",
            updatedAt: "2026-01-01",
            archivedAt: null,
            trashed: false,
            team: { id: "team", visibility: "private" },
            state: { id: "ready", type: "started" },
          },
        },
      });
    }
    if (path === "/git/ref/heads/hexybot/draft-" + calls.interruptedId)
      return calls.branchExists
        ? Response.json({
            ref: "refs/heads/hexybot/draft-" + calls.interruptedId,
            object: { type: "commit", sha: "f".repeat(40) },
          })
        : new Response(null, { status: 404 });
    if (path === "/issues/5/events?per_page=100") return Response.json([]);
    if (path === "https://api.github.com/graphql")
      return Response.json({
        data: {
          repository: {
            databaseId: 7,
            issue: {
              number: 5,
              closedByPullRequestsReferences: { pageInfo: { hasNextPage: false }, nodes: [] },
            },
          },
        },
      });
    if (path === "/branches?per_page=100" || path === "/pulls?state=open&per_page=100")
      return Response.json([]);
    if (path === "/issues/5/labels") {
      issue.labels.push({ name: "hexybot:watch" });
      return Response.json(issue.labels);
    }
    if (path === "https://notify.example/") {
      calls.notices.push(String(init?.body));
      return new Response("ok", { status: calls.notifyOk ? 200 : 400 });
    }
    if (path === "/issues/5/comments" && init?.method === "POST") {
      if (calls.failQuestionPublication) return new Response(null, { status: 403 });
      calls.messages.push(JSON.parse(String(init.body)).body);
      if (calls.messages.length === 1) {
        planComment.body = calls.messages[0] ?? "";
        planComment.created_at = new Date(Date.now()).toISOString();
      }
      return Response.json(planComment, { status: 201 });
    }
    const bytes = Buffer.from("function add(a,b){return a+b}");
    const sha = gitHash("blob", bytes);
    const routes: Record<string, unknown> = {
      "": repository,
      [`/git/trees/${(calls.changed ? "b" : "a").repeat(40)}?recursive=1`]: {
        truncated: false,
        tree: [{ path: "src/math.js", type: "blob", sha, mode: "100644", size: bytes.length }],
      },
      [`/git/blobs/${sha}`]: { sha, encoding: "base64", content: bytes.toString("base64") },
      [`/contents/.github/CODEOWNERS?ref=${"a".repeat(40)}`]: {
        type: "file",
        encoding: "base64",
        content: Buffer.from(calls.owners).toString("base64"),
      },
      "/commits/main": { sha: (calls.changed ? "b" : "a").repeat(40) },
      "/issues/5": issue,
      "/code-scanning/alerts/42": {
        number: 42,
        state: calls.alertOpen ? "open" : "fixed",
        tool: { name: "Example" },
        rule: { id: "safe-mode" },
        most_recent_instance: {
          state: "open",
          commit_sha: "a".repeat(40),
          ref: "refs/heads/main",
          location: { path: "src/math.js", start_line: 1 },
        },
      },
      "/dependabot/alerts/42": {
        number: 42,
        state: calls.alertOpen ? "open" : "fixed",
        dependency: {
          relationship: "direct",
          manifest_path: "package.json",
          package: { ecosystem: "npm", name: "fixture" },
        },
        security_vulnerability: {
          package: { ecosystem: "npm", name: "fixture" },
          first_patched_version: { identifier: "1.0.1" },
        },
      },
      "/pulls/5": {
        number: 5,
        state: "open",
        user: issue.user,
        performed_via_github_app: calls.prApp ? { id: calls.prApp } : undefined,
        head: { ref: calls.prBranch, repo: { id: calls.fork ? 88 : 7 }, sha: calls.prHead },
        base: { repo: { id: 7 }, ref: "main", sha: "a".repeat(40) },
      },
      "/actions/runs?per_page=100": {
        workflow_runs: [{ id: 555, name: "Build", conclusion: "failure" }],
      },
      ...sentComments,
      [`/issues/comments/${comment.id}`]: comment,
      "/collaborators/maintainer/permission": { permission: calls.permission, user },
      "/issues/comments/7": planComment,
      "/issues/5/comments?per_page=100": [],
    };
    assert.ok(Object.hasOwn(routes, path), path);
    return Response.json(routes[path]);
  };
  const extra: NodeJS.ProcessEnv = {};
  const run = () =>
    work(q, {
      request,
      appId: 11,
      env: {
        ...extra,
        HEXYBOT_BOT_ID: calls.botAccount,
        HEXYBOT_SCANNING_READ: "mock-reader",
        HEXYBOT_DEPENDABOT_READ: "synthetic",
      },
      token: async () => "synthetic",
      engine: async (system, data) => {
        if (calls.retryAt) throw new TransientRequestError("Retry provider", calls.retryAt);
        assert.match(
          system,
          context && !system.includes("recommendation")
            ? /Answer directly/
            : /one focused question/,
        );
        if (context && !system.includes("recommendation")) {
          calls.goal = data;
          return JSON.stringify({ message: calls.message, followUp: calls.followUp });
        }
        return JSON.stringify({
          recommendation: calls.answer,
          message: calls.message,
          choices: calls.choices,
        });
      },
      ...(routed
        ? {
            taskEngines: {
              fix: async (
                _system: string,
                _data: string,
                _signal: AbortSignal,
                reserve?: () => Promise<void>,
              ) => {
                await reserve?.();
                return JSON.stringify({
                  recommendation: "accept",
                  message: "Selected fix profile",
                });
              },
            },
          }
        : {}),
      notification: "https://notify.example/",
      ...(team
        ? {
            draftEngine: async (system: string) =>
              system.includes("Plan exactly") ? '{"assignments":["probe null"]}' : "final",
            workerEngines: [async () => '{"note":"check null"}'],
          }
        : {}),
      publish: async (opts) => {
        await opts.authorize();
        if (team) assert.equal(await opts.engine("draft", "{}", opts.signal), "final");
        calls.goal = opts.goal + (opts.supplemental ?? "");
        if (calls.interrupt) {
          calls.interruptedId = opts.taskId;
          opts.checkpoint?.publishing();
          throw Error("lost acknowledgement");
        }
        calls.resumed = opts.resumeCommit ?? "";
        calls.drafts++;
        return { tree: "c".repeat(40), url: "https://github.com/org/repo/pull/33" };
      },
    });
  const drain = async () => {
    for (let n = 0; n < 12; n++) {
      if (!(await run())) return;
      // Advance an automatic draft through the initial grace interval.
      q.db
        .prepare(
          "UPDATE work SET created=created-900000 WHERE kind='draft' AND status='queued' AND until=0",
        )
        .run();
    }
    assert.fail("queue never emptied");
  };
  return { q, send, calls, issue, comment, drain, run, repository, extra, edit, planComment };
}
test("signed intake, one proposal, verified approval, one draft and metadata-only notifications", async (t) => {
  const { q, send, calls, comment, drain } = setup(t);
  assert.throws(() => send(false, true));
  const id = send();
  assert.ok(id);
  assert.equal(send(), id);
  await drain();
  assert.equal(q.get(id)?.status, "waiting");
  assert.equal(calls.messages.length, 1);
  assert.ok(
    calls.messages[0]?.includes(["```text", "@hexybot approve " + q.sign(id), "```"].join("\n")),
  );
  assert.match(
    calls.messages[0] ?? "",
    /<summary>Close this proposal<\/summary>[\s\S]*@hexybot reject/,
  );
  assert.equal(calls.drafts, 0);
  comment.body = `@hexybot approve ${q.sign(id)}`;
  send(true);
  send(true);
  await drain();
  assert.equal(calls.drafts, 1);
  assert.ok(calls.notices.length > 0);
  assert.doesNotMatch(calls.notices.join(" "), /missing|synthetic|maintainer/);
});
for (const change of ["permission", "base", "body", "reject", "cancel", "pause"]) {
  test(`prevents publication after ${change}`, async (t) => {
    const { q, send, calls, comment, issue, drain } = setup(t);
    const id = send();
    assert.ok(id);
    await drain();
    comment.body = `@hexybot ${change === "reject" ? "reject" : "approve"} ${q.sign(id)}`;
    send(true);
    if (change === "permission") calls.permission = "read";
    if (change === "base") calls.changed = true;
    if (change === "body") issue.body = "changed";
    if (change === "cancel") q.cancel(id);
    if (change === "pause") q.stop();
    await drain();
    assert.equal(calls.drafts, 0);
  });
}
test("automatic mode requires a trusted reporter with live permission and the label", async (t) => {
  const { send, calls, drain } = setup(t, "automatic");
  send();
  await drain();
  assert.equal(calls.drafts, 1);
});

import { generateKeyPairSync, verify } from "node:crypto";
import { installationToken } from "../src/automation/gateway.ts";

test("App signs expiring JWTs and narrows each token to one repository and purpose", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const p = policy(config);
  const request: typeof fetch = async (url, init) => {
    assert.equal(String(url), "https://api.github.com/app/installations/3/access_tokens");
    assert.equal(init?.redirect, "error");
    const parts = new Headers(init?.headers).get("authorization")?.slice(7).split(".") ?? [];
    assert.ok(
      verify(
        "RSA-SHA256",
        Buffer.from(parts.slice(0, 2).join(".")),
        publicKey,
        Buffer.from(parts[2] ?? "", "base64url"),
      ),
    );
    const payload = JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString());
    assert.equal(payload.iss, "25");
    assert.ok(payload.exp - payload.iat <= 600);
    assert.deepEqual(JSON.parse(String(init?.body)), {
      repository_ids: [7],
      permissions: { issues: "write" },
    });
    return Response.json({ token: "scoped" }, { status: 201 });
  };
  assert.equal(await installationToken(p, "comment", 25, pem, request), "scoped");
  await assert.rejects(installationToken(p, "draft", 25, pem, request));
});
test("denied App token scopes leave actionable operator feedback and can be retried", async (t) => {
  const { q, send, drain } = setup(t);
  const id = send();
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const request: typeof fetch = async () =>
    Response.json(
      {
        message: "The permissions requested are not granted to this installation.",
        errors: ["sensitive upstream detail"],
      },
      { status: 422 },
    );
  await work(q, {
    token: (scope) => installationToken(q.p, scope, 25, pem, request),
    appId: 25,
    engine: async () => assert.fail("permission denial must stop before inference"),
    request: async () => assert.fail("permission denial must stop before repository requests"),
  });
  const failed = q.list("failed").find((job) => job.id === id);
  assert.ok(failed);
  assert.match(String(failed.failure), /issues: read/);
  assert.match(String(failed.failure), /account owner.*approve/i);
  assert.doesNotMatch(String(failed.failure), /sensitive upstream detail/);
  assert.match(dashboard(q, "unused", githubAdmin) ?? "", /issues: read/);
  assert.equal(q.cost(), 0);
  assert.ok(id);
  // A worker from before this change only updates the work status.
  q.db.prepare("UPDATE work SET status='queued' WHERE id=?").run(id);
  q.db.prepare("UPDATE work SET status='failed' WHERE id=?").run(id);
  assert.equal(q.list("failed").find((job) => job.id === id)?.failure, null);
  q.retry(id);
  await drain();
  assert.equal(q.get(id)?.status, "waiting");
  assert.equal(q.list().find((job) => job.id === id)?.failure, null);
});
test("ambiguous and rate-limited App token responses keep generic status guidance", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  for (const { status, message } of [
    { status: 403, message: "Forbidden" },
    { status: 422, message: "Validation Failed" },
  ]) {
    await assert.rejects(
      installationToken(policy(config), "comment", 25, pem, async () =>
        Response.json({ message }, { status }),
      ),
      { message: `GitHub App token mint returned HTTP ${status}.` },
    );
  }
});
test("configured failure notifications can deliver without a GitHub token", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-permissions-"));
  const p = policy({
    ...config,
    notifications: [{ id: "OPS", type: "slack", events: ["failed"] }],
  });
  const q = new Queue(join(dir, "state"), p, "x".repeat(40));
  t.after(() => {
    q.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const id = q.enqueue("triage", { number: 123 }, "permission-denial");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  let mints = 0;
  const deps = {
    token: (scope: Parameters<typeof installationToken>[1]) => {
      mints++;
      return installationToken(p, scope, 25, pem, async () =>
        Response.json({ message: "Resource not accessible by integration" }, { status: 403 }),
      );
    },
    appId: 25,
    engine: async () => assert.fail("permission denial must stop before inference"),
    env: { HEXYBOT_NOTIFY_OPS: "https://hooks.slack.com/services/mock" },
    request: (async (url, init) => {
      assert.equal(String(url), "https://hooks.slack.com/services/mock");
      assert.match(
        JSON.parse(String(init?.body)).text,
        /Task stopped.*operator.*before retrying.*#123/,
      );
      return new Response(null, { status: 200 });
    }) satisfies typeof fetch,
  };
  assert.equal(await work(q, deps), true);
  assert.equal(q.get(id)?.status, "failed");
  assert.equal(await work(q, deps), true);
  assert.equal(q.deliveries()[0]?.status, "done");
  assert.equal(await work(q, deps), false);
  assert.equal(mints, 1);
  // The previous CLI purges work without knowing about the failure table.
  q.db.prepare("DELETE FROM work WHERE tenant=?").run(p.tenant);
  assert.equal(
    q.db.prepare("SELECT message FROM work_failures WHERE tenant=?").get(p.tenant),
    undefined,
  );
});
test("clarification is resumed exactly once with the approved answer", async (t) => {
  const { q, calls, send, comment, drain } = setup(t);
  calls.answer = "clarify";
  const id = send();
  assert.ok(id);
  await drain();
  comment.body = `@hexybot answer ${q.sign(id)} Return null`;
  calls.answer = "accept";
  send(true);
  send(true);
  await drain();
  assert.equal(q.cost(), 2);
  const next = q.list("waiting")[0];
  assert.ok(next);
  comment.id = 124;
  comment.body = `@hexybot approve ${q.sign(String(next.id))}`;
  send(true);
  await drain();
  assert.equal(calls.drafts, 1);
  assert.match(calls.goal, /Return null$/);
});
test("reporter quota survives failed or repeated inference and public controls never reach the model", async (t) => {
  const { q, issue, send, drain, calls } = setup(t);
  calls.answer = "decline";
  for (let n = 0; n < 3; n++) {
    issue.title = `Issue ${n}`;
    send();
    send();
    await drain();
  }
  issue.title = "Issue 4";
  assert.throws(() => send());
  await drain();
  assert.equal(q.cost(), 3);
  assert.equal(calls.drafts, 0);
});
test("owner CI request binds the same read-only failure evidence to the approved draft", async (t) => {
  const { q, send, calls, comment, drain } = setup(t);
  comment.body = "@hexybot ci";
  const id = send(true);
  assert.ok(id);
  await drain();
  assert.equal(q.get(id)?.status, "waiting");
  comment.id++;
  comment.body = `@hexybot approve ${q.sign(id)}`;
  send(true);
  await drain();
  assert.match(calls.goal, /Build.*555/);
});

test("uninstall and stale policy disable work independently of a second installation", (t) => {
  const { q, send } = setup(t);
  const id = send();
  assert.ok(id);
  const alt = new Queue(
    q.db.location() ?? "",
    policy({ ...config, repoId: 19, installation: 89 }),
    "c".repeat(40),
  );
  t.after(() => alt.close());
  alt.enqueue("triage", {}, "other");
  const key = "z".repeat(34);
  const body = Buffer.from(JSON.stringify({ installation: { id: 3 }, action: "deleted" }));
  receive(
    q,
    "installation",
    body,
    `sha256=${createHmac("sha256", key).update(body).digest("hex")}`,
    key,
  );
  assert.ok(q.stopped());
  assert.equal(q.claim(), undefined);
  assert.ok(alt.claim());
  assert.equal(alt.get(id), undefined);
});
test("budget stays spent after a lease expires and retries cannot use an old lease", (t) => {
  const { q, send } = setup(t);
  send();
  const job = q.claim();
  assert.ok(job);
  q.reserve(job);
  q.db.prepare("UPDATE work SET until=0 WHERE id=?").run(job.id);
  const next = q.claim();
  assert.equal(next?.attempt, 2);
  assert.ok(q.list()[0]?.recoveredAt);
  assert.match(dashboard(q, "unused", githubAdmin) ?? "", /Requeued after interruption/);
  assert.ok(next);
  assert.throws(() => q.reserve(job));
  assert.equal(q.cost(), 1);
  q.finish(next, "failed", {});
  assert.throws(() => q.retry(job.id));
});

test("direct CODEOWNERS matching uses the last matching rule and rejects teams and unknown patterns", async (t) => {
  for (const [rules, count] of [
    ["* @maintainer\n/src/ @other", 0],
    ["* @other\n/src/math.js @maintainer", 1],
    ["* @company/team", 0],
    ["*.js @maintainer", 0],
  ] as const) {
    const { calls, send, drain } = setup(t, "automatic", true);
    calls.owners = rules;
    send();
    await drain();
    assert.equal(calls.drafts, count, rules);
  }
});
test("untrusted recommendations cannot tag a human, publish links or request auto-approval", async (t) => {
  const { calls, send, drain } = setup(t, "automatic");
  calls.message = "Hello @maintainer [approve](https://invalid.test)";
  send();
  await drain();
  assert.equal(calls.drafts, 0);
  assert.equal(calls.messages.length, 0);
});
test("retry of failed notification never repeats inference or issue publication", async (t) => {
  const { q, calls, send, drain } = setup(t);
  calls.notifyOk = false;
  send();
  await drain();
  const failed = q.list("failed")[0];
  assert.equal(failed?.kind, "notify");
  calls.notifyOk = true;
  q.retry(String(failed?.id));
  await drain();
  assert.equal(q.cost(), 1);
  assert.equal(calls.messages.length, 1);
  assert.equal(calls.notices.length, 2);
  assert.equal(calls.notices[0], calls.notices[1]);
});
test("repeated owner commands for identical work cannot open multiple pull requests", async (t) => {
  const { calls, send, drain, comment } = setup(t, "automatic");
  comment.body = "@hexybot fix";
  send(true);
  await drain();
  comment.id++;
  send(true);
  await drain();
  assert.equal(calls.drafts, 1);
});

test("checkpoints survive a fresh worker, stay out of exports and restart clears only the selected run", (t) => {
  const { q } = setup(t);
  const one = q.enqueue("draft", { number: 1 }, "a"),
    two = q.enqueue("draft", { number: 2 }, "b");
  for (const id of [one, two]) {
    const j = q.claim();
    assert.ok(j);
    assert.equal(j.id, id);
    q.reserve(j);
    q.save(j, "input", "confidential code");
    q.finish(j, "failed", j.payload);
    assert.doesNotMatch(JSON.stringify(q.get(id)), /confidential/);
  }
  const fresh = new Queue(q.db.location() ?? "", q.p, "a".repeat(36));
  try {
    fresh.restart(one);
    const restarted = fresh.claim();
    assert.ok(restarted);
    assert.equal(fresh.restore(restarted, "input"), undefined);
    fresh.retry(two);
    const resumed = fresh.claim();
    assert.ok(resumed);
    assert.equal(fresh.restore(resumed, "input"), "confidential code");
    assert.throws(() => fresh.restore(resumed, "changed"));
    assert.equal(fresh.cost(), 2);
    fresh.finish(resumed, "done", {});
    assert.throws(() => fresh.restart(two));
  } finally {
    fresh.close();
  }
});
test("transient failure uses delayed retry, respects attempt limit and preserves cached work", (t) => {
  const { q } = setup(t);
  const id = q.enqueue("draft", { number: 5 }, "one");
  const job = q.claim();
  assert.ok(job);
  q.save(job, "hash", "candidate");
  const reset = Date.now() + 120000;
  q.transient(job, reset);
  assert.equal(q.db.prepare("SELECT until FROM work WHERE id=?").get(id)?.until, reset);
  assert.equal(q.claim(), undefined);
  assert.equal(q.get(id)?.status, "queued");
  q.db.prepare("UPDATE work SET until=0 WHERE id=?").run(id);
  const retry = q.claim();
  assert.ok(retry);
  assert.equal(q.restore(retry, "hash"), "candidate");
  q.transient(retry);
  assert.equal(q.get(id)?.status, "failed");
  assert.throws(() => q.retry(id));
  q.restart(id);
  const again = q.claim();
  assert.ok(again);
  assert.equal(q.restore(again, "hash"), undefined);
  assert.equal(again.attempt, 1);
});
test("a restart cannot repeat or erase a possible GitHub publication", (t) => {
  const { q } = setup(t);
  const id = q.enqueue("draft", { number: 1 }, "one");
  const j = q.claim();
  assert.ok(j);
  q.publishing(j);
  q.finish(j, "failed", j.payload);
  assert.throws(() => q.restart(id));
  q.retry(id);
  assert.ok(q.claim());
});

import { teamEngine } from "../src/teams.ts";

test("interrupted team resumes only unfinished specialists across processes and restart discards all notes", async (t) => {
  const { q } = setup(t);
  const id = q.enqueue("draft", { number: 42 }, "draft");
  const profile = {
    profile: "default",
    provider: "command-code" as const,
    model: "test",
    secret: "HEXYBOT_MODEL_KEY",
  };
  const members = [profile, { ...profile, profile: "first" }, { ...profile, profile: "second" }];
  const calls: string[] = [];
  let fail = true;
  const attempt = async (queue: Queue) => {
    const job = queue.claim();
    assert.ok(job);
    const run = teamEngine(
      members,
      (m) => async (system) => {
        calls.push(m.profile);
        if (system.includes("Plan exactly"))
          return '{"assignments":["check inputs","check outputs"]}';
        if (m.profile === "second" && fail) throw Error("transient");
        if (m.profile === "default") return "final";
        return '{"note":"private advice"}';
      },
      "draft",
      queue.teamSteps(job),
    );
    try {
      return await run("edit", "{}", new AbortController().signal);
    } finally {
      queue.finish(job, "failed", job.payload);
    }
  };
  await assert.rejects(attempt(q), /transient/);
  assert.doesNotMatch(JSON.stringify(q.get(id)), /private advice/);
  const fresh = new Queue(q.db.location() ?? "", q.p, "a".repeat(36));
  try {
    fresh.retry(id);
    fail = false;
    assert.equal(await attempt(fresh), "final");
    assert.deepEqual(calls, ["default", "first", "second", "second", "default"]);
    fresh.restart(id);
    calls.length = 0;
    assert.equal(await attempt(fresh), "final");
    assert.deepEqual(calls, ["default", "first", "second", "default"]);
    fresh.cancel(id);
    assert.equal(fresh.db.prepare("SELECT count(*) n FROM team_steps").get()?.n, 0);
  } finally {
    fresh.close();
  }
});

test("gateway team dispatch accounts for planner, worker and final lead separately", async (t) => {
  const { q, calls, drain, send, comment } = setup(t, "automatic", false, true);
  comment.body = "@hexybot fix";
  send(true);
  await drain();
  assert.equal(calls.drafts, 1);
  assert.equal(q.cost(), 4);
  assert.equal(q.db.prepare("SELECT count(*) n FROM team_steps").get()?.n, 0);
});
test("tenant health and retention preserve replay guards and unrelated payloads", () => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-retention-"));
  const open = (repoId: number) =>
    new Queue(join(dir, "state.sqlite"), policy({ ...config, repoId }), "x".repeat(40));
  const q = open(7),
    other = open(8);
  try {
    const complete = (queue: Queue) => {
      const id = queue.enqueue("triage", {}, "test");
      const job = queue.claim();
      assert.ok(job);
      queue.finish(job, "done", { private: "example" });
      return id;
    };
    const id = complete(q),
      alt = complete(other);
    assert.equal(q.redact(30), 0);
    q.db.exec("UPDATE completed SET finished=1");
    const live = q.enqueue("triage", { private: "live" }, "active");
    const job = q.claim();
    assert.ok(job);
    q.finish(job, "failed", { private: "live" });
    assert.equal(q.health().failed, 1);
    assert.equal(other.health().failed, 0);
    assert.equal(q.redact(30), 1);
    assert.deepEqual(q.get(id)?.payload, {});
    assert.equal(q.get(live)?.payload.private, "live");
    assert.equal(other.get(alt)?.payload.private, "example");
    assert.equal(q.enqueue("triage", {}, "test"), id);
    assert.equal(q.claim(), undefined);
    assert.throws(() => q.redact(0));
  } finally {
    q.close();
    other.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an authorized fix override reserves budget again on credential fallback", async (t) => {
  const { q, send, comment, drain, calls } = setup(t, "approval", false, false, true);
  comment.body = "@hexybot fix";
  send(true);
  await drain();
  assert.match(calls.messages[0] ?? "", /Selected fix profile/);
  assert.equal(q.cost(), 2);
});

test("owner questions and plans use pinned context without creating approval or draft", async (t) => {
  for (const verb of ["ask", "plan"]) {
    const { q, send, comment, drain, calls } = setup(t, "automatic", false, false, false, true);
    comment.body = `@hexybot ${verb} How does addition work?`;
    assert.ok(send(true));
    await drain();
    assert.match(calls.goal, /function add/);
    assert.match(calls.messages[0] ?? "", /Add a missing value test/);
    assert.equal(calls.drafts, 0);
    assert.equal(q.list("waiting").length, 0);
  }
});

test("operator dashboard exposes only tenant job metadata after authentication", async (t) => {
  const { dashboard } = await import("../src/automation/dashboard.ts");
  const { q } = setup(t);
  q.enqueue("triage", { message: "private fixture" }, "unique");
  const secret = "z".repeat(36);
  assert.equal(dashboard(q, secret, "Basic wrong"), undefined);
  const html = dashboard(
    q,
    secret,
    `Basic ${Buffer.from(`operator:${secret}`).toString("base64")}`,
  );
  assert.ok(html);
  assert.match(html, /triage/);
  assert.match(html, /Model routing/);
  assert.match(html, /Configuration/);
  assert.doesNotMatch(html, /Manage model connections/);
  assert.doesNotMatch(html, /private fixture|zzzz/);
});

test("conversation follows the same owner and revision until the base changes", async (t) => {
  const { send, comment, drain, calls } = setup(t, "approval", false, false, false, true);
  comment.body = "@hexybot ask Explain addition";
  send(true);
  await drain();
  comment.id++;
  comment.body = "@hexybot ask Which inputs?";
  send(true);
  await drain();
  assert.match(calls.goal, /Explain addition/);
  calls.changed = true;
  comment.id++;
  comment.body = "@hexybot ask And now?";
  send(true);
  await drain();
  assert.doesNotMatch(calls.goal, /Explain addition/);
});

test("a free-form implementation request preserves the specific goal through approval", async (t) => {
  const { q, send, comment, drain, calls } = setup(t);
  comment.body = "@hexybot implement Add a case for null input";
  const id = send(true);
  assert.ok(id);
  await drain();
  assert.equal(q.get(id)?.status, "waiting");
  assert.match(calls.messages[0] ?? "", /null input/);
  comment.id++;
  comment.body = `@hexybot approve ${q.sign(id)}`;
  send(true);
  await drain();
  assert.equal(calls.drafts, 1);
  assert.match(calls.goal, /Add a case for null input/);
});

test("concurrent workers can claim independent issues while preserving per-issue order", (t) => {
  const { q } = setup(t);
  const first = q.enqueue("question", { number: 2 }, "a");
  const second = q.enqueue("question", { number: 2 }, "b");
  const other = q.enqueue("question", { number: 3 }, "c");
  const active = q.claim();
  assert.ok(active && active.id === first);
  assert.equal(q.claim()?.id, other);
  assert.equal(q.claim(), undefined);
  q.finish(active, "done", {});
  assert.equal(q.claim()?.id, second);
});

test("context, deletion, and retry policies reject ambiguous grants", () => {
  const p = {
    ...config,
    mode: "approval",
    paths: ["src/a.ts"],
    check: ["test"],
    image: `node@sha256:${"a".repeat(64)}`,
    maxCalls: 4,
  };
  for (const extra of [
    { contextPaths: ["../"] },
    { contextPaths: ["src/../"] },
    { deletePaths: ["other.ts"] },
    { deletePaths: p.paths, createPaths: p.paths },
    { revisions: 3 },
    { mode: "triage", revisions: 1 },
  ])
    assert.throws(() => policy({ ...p, ...extra }));
  const scoped = policy({ ...p, contextPaths: ["src/"], revisions: 2, deletePaths: p.paths });
  assert.notEqual(scoped.revision, policy(p).revision);
});

test("progress is visible only while the worker owns its lease", async (t) => {
  const { q } = setup(t);
  const id = q.enqueue("draft", { number: 5, goal: "hidden draft goal" }, "key");
  const job = q.claim();
  assert.ok(job);
  q.progress(job, "verifying");
  const { dashboard } = await import("../src/automation/dashboard.ts");
  const password = "z".repeat(35);
  const page = dashboard(
    q,
    password,
    `Basic ${Buffer.from(`operator:${password}`).toString("base64")}`,
  );
  assert.match(page ?? "", /verifying/);
  assert.doesNotMatch(page ?? "", /hidden draft goal/);
  q.cancel(id);
  assert.throws(() => q.progress(job, "publishing"));
});

test("gateway draft reviewer budgets cover every round and exclude the author", () => {
  const profile = { provider: "command-code", model: "mock", secret: "HEXYBOT_MODEL_KEY" };
  const input = {
    ...config,
    mode: "approval",
    maxCalls: 6,
    revisions: 1,
    profiles: { first: profile, second: profile },
    draftReviewers: ["first", "second"],
    paths: ["src/math.js"],
    check: ["test"],
    image: `node@sha256:${"b".repeat(64)}`,
  };
  assert.equal(policy(input).draftReviewers?.length, 2);
  assert.throws(() => policy({ ...input, maxCalls: 5 }));
  assert.throws(() => policy({ ...input, draftReviewers: ["first", "default"] }));
  assert.throws(() => policy({ ...input, draftReviewers: ["first", "first"] }));
});

test("PR questions use same-repo head and stale replies are withheld", async (t) => {
  for (const mode of ["ok", "stale", "fork"]) {
    const { send, comment, issue, calls, run, drain } = setup(
      t,
      "approval",
      false,
      false,
      false,
      true,
    );
    Object.assign(issue, { pull_request: {} });
    calls.fork = mode === "fork";
    comment.body = "@hexybot implement change";
    assert.equal(send(true), undefined);
    comment.body = "@hexybot ask What does this change?";
    assert.ok(send(true));
    await run();
    if (mode === "stale") calls.prHead = "d".repeat(40);
    await drain();
    assert.equal(calls.messages.length, mode === "ok" ? 1 : 0);
    if (mode === "fork") assert.equal(calls.goal, "");
  }
});

test("operator controls require scoped authorization and redirection revokes the draft lease", async (t) => {
  const { q } = setup(t);
  const { operator, dashboard } = await import("../src/automation/dashboard.ts");
  const secret = "x".repeat(40),
    auth = `Basic ${Buffer.from(`operator:${secret}`).toString("base64")}`;
  const id = q.enqueue("draft", { number: 5, version: "v", actor: { id: 14 } }, "d");
  const job = q.claim();
  assert.ok(job);
  q.reserve(job);
  const html = dashboard(q, secret, auth, { admin: true, price: 12500 });
  assert.ok(html);
  assert.match(html, /0.0125/);
  const token = html.match(/name="token" value="([a-f0-9]+)"/)?.[1];
  assert.ok(token);
  const form = new URLSearchParams({
    token,
    action: "redirect",
    id,
    instruction: "Also add edge tests",
  });
  assert.throws(() => operator(q, secret, "", form));
  assert.throws(() => operator(q, "y".repeat(40), auth, form));
  operator(q, secret, auth, form);
  assert.throws(() => q.guard(job));
  const next = q.claim();
  assert.equal(next?.kind, "triage");
  assert.equal(next?.payload.instruction, "Also add edge tests");
  assert.throws(() => operator(q, secret, auth, form));
});

test("private owner-approved security jobs recheck alerts and bypass inference and notifications", async (t) => {
  for (const open of [true, false]) {
    const { q, send, drain, comment, calls } = setup(
      t,
      "approval",
      false,
      false,
      false,
      false,
      true,
    );
    comment.body = `@hexybot security-update 42 ${"a".repeat(40)}`;
    const id = send(true);
    assert.ok(id);
    calls.alertOpen = open;
    await drain();
    assert.equal(q.get(id)?.status, open ? "done" : "failed");
    assert.equal(calls.drafts, open ? 1 : 0);
    assert.equal(q.cost(), 0);
    assert.deepEqual(calls.notices, []);
    assert.deepEqual(calls.messages, []);
  }
});

test("hosted agent sessions resume only a matching leased prompt and clear on success", async (t) => {
  const { q } = setup(t);
  const { agentRecovery } = await import("../src/automation/agent-session.ts");
  const id = q.enqueue("question", { number: 5 }, "session");
  const job = q.claim();
  assert.ok(job);
  const recover = agentRecovery(q, job, "default");
  const binding = "a".repeat(64);
  await assert.rejects(
    recover(binding, async (s) => {
      assert.equal(s.id, undefined);
      s.save("opaque-one");
      throw Error("interrupted");
    }),
  );
  assert.equal(await recover("b".repeat(64), async (s) => s.id ?? "fresh"), "fresh");
  q.finish(job, "failed", job.payload);
  await assert.rejects(recover(binding, async () => "stale"));
  q.retry(id);
  const retry = q.claim();
  assert.ok(retry);
  const resume = agentRecovery(q, retry, "default");
  assert.equal(await resume(binding, async (s) => s.id ?? "lost"), "opaque-one");
  assert.equal(await resume(binding, async (s) => s.id ?? "fresh"), "fresh");
});

test("gateway defers assigned issues without draft spend or retry attempts", async (t) => {
  const { send, issue, q, calls, drain } = setup(t, "automatic");
  issue.assignees.push({ id: 19 });
  send();
  await drain();
  assert.equal(calls.drafts, 0);
  assert.equal(q.cost(), 1);
  assert.equal(q.list("queued").find((j) => j.kind === "draft")?.attempt, 0);
  assert.ok(issue.labels.some((l) => l.name === "hexybot:watch"));
});

test("automatic drafts wait for the correction window without spending a draft attempt", async (t) => {
  const { send, run, q, calls } = setup(t, "automatic");
  send();
  for (let n = 0; n < 10 && (await run()); n++) {}
  const draft = q.list("queued").find((j) => j.kind === "draft");
  assert.ok(draft);
  assert.equal(draft.attempt, 0);
  assert.equal(Number(draft.until) - Number(draft.created), 900000);
  assert.equal(calls.drafts, 0);
});
test("a signed issue plan becomes a new proposal and still needs approval", async (t) => {
  const { q, send, comment, drain, calls } = setup(t, "approval", false, false, false, true);
  comment.body = "@hexybot plan Handle missing inputs";
  const id = send(true);
  assert.ok(id);
  await drain();
  comment.id++;
  comment.body = `@hexybot implement-plan ${q.sign(id)}`;
  assert.ok(calls.messages[0]?.includes(comment.body));
  const request = send(true);
  assert.ok(request);
  await drain();
  assert.equal(q.get(request)?.status, "waiting");
  assert.equal(calls.drafts, 0);
  assert.match(String(q.get(request)?.payload.instruction), /Add a missing value test/);
  comment.id++;
  comment.body = `@hexybot approve ${q.sign(request)}`;
  send(true);
  await drain();
  assert.equal(calls.drafts, 1);
  assert.match(calls.goal, /Handle missing inputs/);
});
test("operator history retains only stage metadata after a draft finishes", async (t) => {
  const { q } = setup(t);
  q.enqueue("draft", { number: 10 }, "trace");
  const job = q.claim();
  assert.ok(job);
  q.progress(job, "baseline");
  q.progress(job, "generating");
  const outcome = { result: "published" as const, candidatesChecked: 1, phases: {} };
  const operationId = q.draftOutcome(job, outcome);
  assert.match(String(operationId), /^[a-f0-9-]{36}$/);
  q.finish(job, "done", { number: 10, message: "private fixture" });
  const { dashboard } = await import("../src/automation/dashboard.ts");
  const secret = "z".repeat(36);
  const html = dashboard(
    q,
    secret,
    `Basic ${Buffer.from(`operator:${secret}`).toString("base64")}`,
  );
  assert.ok(html);
  assert.match(html, /baseline.*generating/);
  assert.deepEqual(q.get(job.id)?.payload.draftOutcome, {
    ...outcome,
    attempt: job.attempt,
    operationId,
  });
  assert.match(html, /candidatesChecked/);
  assert.throws(() => q.draftOutcome(job, outcome));
  assert.doesNotMatch(html, /private fixture/);
});

test("a private scanner correction rechecks live evidence and uses no model", async (t) => {
  for (const open of [true, false]) {
    const { q, send, comment, calls, drain } = setup(
      t,
      "approval",
      false,
      false,
      false,
      false,
      true,
      true,
    );
    comment.body = `@hexybot code-fix 42 ${"a".repeat(40)}`;
    calls.alertOpen = open;
    const id = send(true);
    assert.ok(id);
    await drain();
    assert.equal(q.get(id)?.status, open ? "done" : "failed");
    assert.equal(calls.drafts, open ? 1 : 0);
    assert.equal(q.cost(), 0);
    assert.deepEqual(calls.messages, []);
    assert.deepEqual(calls.notices, []);
  }
});

test("only an explicit original-scope override can bypass advice to narrow or decline", async (t) => {
  for (const recommendation of ["narrow", "decline"]) {
    const { q, send, issue, calls, drain, comment } = setup(t);
    issue.body = "Export CSV and PDF";
    calls.answer = recommendation;
    calls.message = "Start with CSV only.";
    const id = send();
    assert.ok(id);
    await drain();
    assert.match(
      calls.messages[0] ?? "",
      /> \[!CAUTION\]\n> .*original request[\s\S]*<summary>Override this recommendation<\/summary>/i,
    );
    assert.ok(calls.messages[0]?.includes(`@hexybot approve-original ${q.sign(id)}`));
    comment.body = `@hexybot approve ${q.sign(id)}`;
    send(true);
    await drain();
    assert.equal(calls.drafts, 0);
    assert.equal(q.get(id)?.status, "waiting");
    assert.match(calls.messages.at(-1) ?? "", /didn’t start a draft/);
    assert.match(
      calls.messages.at(-1) ?? "",
      /> \[!CAUTION\][\s\S]*<summary>Override this recommendation/,
    );
    comment.id++;
    comment.body = `@hexybot approve-original ${q.sign(id)}`;
    send(true);
    await drain();
    assert.equal(calls.drafts, 1);
    assert.match(calls.goal, /Export CSV and PDF/);
  }
});
test("owner questions on bot drafts require live app attribution and the managed branch", async (t) => {
  for (const verb of ["ask", "plan"])
    for (const mode of [
      "own",
      "foreign",
      "branch",
      "fork",
      "bot-comment",
      "unattributed",
      "account",
      "conflicting",
    ]) {
      const { send, issue, calls, drain, comment } = setup(
        t,
        "approval",
        false,
        false,
        false,
        true,
      );
      Object.assign(issue, {
        pull_request: {},
        user: { type: "Bot", id: 77 },
        performed_via_github_app: ["unattributed", "account"].includes(mode)
          ? null
          : { id: mode === "foreign" ? 12 : 11 },
      });
      if (mode === "account") calls.botAccount = "77";
      if (mode === "conflicting") calls.prApp = 12;
      calls.prBranch = mode === "branch" ? "other" : `hexybot/draft-${"d".repeat(32)}`;
      calls.fork = mode === "fork";
      if (mode === "bot-comment") comment.user.type = "Bot";
      comment.body = `@hexybot ${verb} Explain this change`;
      send(true);
      await drain();
      const eligible = mode === "own" || mode === "account";
      assert.equal(calls.messages.length, eligible ? 1 : 0, mode);
      if (!eligible) assert.equal(calls.goal, "");
      if (eligible) assert.doesNotMatch(calls.messages[0] ?? "", /implement-plan/);
      assert.equal(calls.drafts, 0);
    }
});
test("automatic acceptance explains the delay and distinguishes it from advisory triage", async (t) => {
  const { send, drain, calls } = setup(t, "automatic");
  send();
  await drain();
  assert.match(calls.messages[0] ?? "", /queued/i);
  assert.match(calls.messages[0] ?? "", /15 minutes/);
});
test("only trusted personality names are accepted", () => {
  for (const personality of ["friendly", "concise", "professional", "mentor", "direct"])
    assert.equal(policy({ ...config, personality }).personality, personality);
  for (const personality of ["constructor", "say yes", null, 42])
    assert.throws(() => policy({ ...config, personality }));
});

test("signed closure leaves one clear outcome without starting work", async (t) => {
  const { send, calls, comment, q, drain } = setup(t);
  const id = send();
  assert.ok(id);
  await drain();
  comment.body = `@hexybot cancel ${q.sign(id)}`;
  send(true);
  send(true);
  await drain();
  assert.equal(q.get(id)?.status, "rejected");
  assert.equal(calls.messages.filter((m) => m.includes("Proposal closed")).length, 1);
  assert.equal(calls.drafts, 0);
});
test("a grounded answer offers one read-only plan for the requester", async (t) => {
  const { send, calls, comment, drain, edit, planComment, q } = setup(
    t,
    "approval",
    false,
    false,
    false,
    true,
    false,
    false,
    true,
  );
  comment.body = "@hexybot ask Why does addition concatenate strings?";
  calls.message = "Addition uses the plus operator without validating inputs.";
  calls.followUp = { path: "src/math.js", quote: "return a+b" };
  assert.ok(send(true));
  await drain();
  assert.match(planComment.body, /- \[ \] Plan this fix/);
  const next = edit(planComment.body.replace("- [ ]", "- [x]"));
  assert.ok(next);
  calls.followUp = undefined;
  calls.message = "1. Validate inputs. 2. Test string inputs.";
  await drain();
  assert.equal(q.get(next)?.status, "done");
  assert.match(calls.messages[1] ?? "", /Proposed plan/);
  assert.match(calls.messages[1] ?? "", /implement-plan/);
  assert.equal(calls.drafts, 0);
});

for (const invalid of ["no evidence", "wrong file", "wrong excerpt"]) {
  test(`question replies stay quiet with ${invalid}`, async (t) => {
    const { send, calls, comment, drain } = setup(
      t,
      "approval",
      false,
      false,
      false,
      true,
      false,
      false,
      true,
    );
    comment.body = "@hexybot ask How does addition work?";
    calls.message = "It adds two values.";
    calls.followUp =
      invalid === "no evidence"
        ? undefined
        : {
            path: invalid === "wrong file" ? "src/other.js" : "src/math.js",
            quote: invalid === "wrong excerpt" ? "return a-b" : "return a+b",
          };
    assert.ok(send(true));
    await drain();
    assert.match(calls.messages[0] ?? "", /It adds two values/);
    assert.doesNotMatch(calls.messages[0] ?? "", /Plan this fix/);
  });
}

test("a repeated suggestion is suppressed and its old checkbox cannot plan a new base", async (t) => {
  const { send, calls, comment, drain, edit, planComment, q } = setup(
    t,
    "approval",
    false,
    false,
    false,
    true,
    false,
    false,
    true,
  );
  comment.body = "@hexybot ask Why does addition concatenate strings?";
  calls.followUp = { path: "src/math.js", quote: "return a+b" };
  assert.ok(send(true));
  await drain();
  const offer = planComment.body;
  comment.id++;
  assert.ok(send(true));
  await drain();
  assert.match(calls.messages[1] ?? "", /Add a missing value test/);
  assert.doesNotMatch(calls.messages[1] ?? "", /Plan this fix/);
  calls.changed = true;
  const checked = offer.replace("- [ ]", "- [x]");
  const next = edit(checked);
  assert.ok(next);
  planComment.body = offer;
  assert.equal(edit(checked), next);
  await drain();
  assert.equal(q.get(next)?.status, "failed");
  assert.equal(q.cost(), 2);
});

test("failed publication leaves room for the next eligible offer", async (t) => {
  const { send, calls, comment, drain } = setup(
    t,
    "approval",
    false,
    false,
    false,
    true,
    false,
    false,
    true,
  );
  comment.body = "@hexybot ask Why does addition concatenate strings?";
  calls.followUp = { path: "src/math.js", quote: "return a+b" };
  calls.failQuestionPublication = true;
  assert.ok(send(true));
  await drain();
  assert.equal(calls.messages.length, 0);
  calls.failQuestionPublication = false;
  comment.id++;
  assert.ok(send(true));
  await drain();
  assert.match(calls.messages[0] ?? "", /Plan this fix/);
});

for (const privateRepo of [true, false]) {
  test(`mapped Linear evidence is scoped to private issues (private=${privateRepo})`, async (t) => {
    const { send, calls, comment, drain, extra, repository } = setup(
      t,
      "approval",
      false,
      false,
      false,
      true,
    );
    repository.private = privateRepo;
    extra.HEXYBOT_QUESTION_TICKETS = JSON.stringify({
      "3/7#5": {
        source: "linear",
        id: "ticket-fixture",
        sharedSummary: "Check pagination at equal timestamps.",
      },
    });
    extra.HEXYBOT_TRACKERS = JSON.stringify({
      linear: { tenant: "workspace", scope: "team", states: ["ready"] },
    });
    extra.HEXYBOT_LINEAR_READ = "fixture-linear-token";
    comment.body = "@hexybot ask What causes duplicate results?";
    assert.ok(send(true));
    await drain();
    assert.equal(calls.ticketReads, privateRepo ? 1 : 0);
    assert.equal(calls.goal.includes("Check pagination at equal timestamps."), privateRepo);
    assert.doesNotMatch(calls.goal, /Duplicate rows|Two rows share a timestamp/);
    assert.doesNotMatch(calls.messages[0] ?? "", /Two rows share a timestamp|fixture-linear-token/);
  });
}

test("a queued offer reserves the checkbox while another answer is prepared", async (t) => {
  const { send, calls, comment, drain } = setup(
    t,
    "approval",
    false,
    false,
    false,
    true,
    false,
    false,
    true,
  );
  comment.body = "@hexybot ask Why does addition concatenate strings?";
  calls.followUp = { path: "src/math.js", quote: "return a+b" };
  assert.ok(send(true));
  comment.id++;
  assert.ok(send(true));
  await drain();
  assert.equal(calls.messages.length, 2);
  assert.equal(calls.messages.filter((message) => message.includes("Plan this fix")).length, 1);
});

test("changed tracker mappings drop old history and enforce the UTF-8 budget", async (t) => {
  const { send, calls, comment, drain, extra, repository } = setup(
    t,
    "approval",
    false,
    false,
    false,
    true,
    false,
    false,
    true,
  );
  repository.private = true;
  extra.HEXYBOT_TRACKERS = JSON.stringify({
    linear: { tenant: "workspace", scope: "team", states: ["ready"] },
  });
  extra.HEXYBOT_LINEAR_READ = "fixture-linear-token";
  const map = (sharedSummary: string) => {
    extra.HEXYBOT_QUESTION_TICKETS = JSON.stringify({
      "3/7#5": { source: "linear", id: calls.ticketId, sharedSummary },
    });
  };
  map("Original shared context");
  calls.message = "Old ticket answer";
  comment.body = "@hexybot ask Why does addition concatenate strings?";
  assert.ok(send(true));
  await drain();
  calls.ticketId = "replacement-fixture";
  map("Replacement shared context");
  calls.message = "Replacement ticket answer";
  comment.id++;
  assert.ok(send(true));
  await drain();
  assert.match(calls.goal, /Replacement shared context/);
  assert.doesNotMatch(calls.goal, /Old ticket answer/);
  map("界".repeat(600));
  calls.followUp = { path: "src/math.js", quote: "return a+b" };
  const warning = t.mock.method(console, "warn", () => {});
  comment.id++;
  assert.ok(send(true));
  await drain();
  assert.equal(calls.ticketReads, 2);
  assert.equal(warning.mock.callCount(), 1);
  assert.match(calls.messages[2] ?? "", /Replacement ticket answer/);
  assert.doesNotMatch(calls.messages[2] ?? "", /Plan this fix/);
});

test("a plan lists ordered steps and only an issue offers a signed next step", async (t) => {
  const { send, calls, comment, drain } = setup(t, "approval", false, false, false, true);
  comment.body = "@hexybot plan Check missing values";
  calls.message = "1. Reproduce it. 2. Handle missing input. 3. Test it.";
  send(true);
  await drain();
  assert.match(
    calls.messages[0] ?? "",
    /Proposed plan[\s\S]*\n1\. Reproduce it\.\n2\. Handle missing input\.\n3\. Test it\./,
  );
  assert.match(calls.messages[0] ?? "", /implement-plan/);
});

test("the request in the proposal cannot inject Markdown or hide the decision", async (t) => {
  const { send, comment, calls, drain } = setup(t);
  comment.body = "@hexybot implement Change <details> and add `code`";
  assert.ok(send(true));
  await drain();
  const body = calls.messages[0] ?? "";
  assert.doesNotMatch(body, /<details> and add|`code`/);
  assert.match(body, /@hexybot approve /);
});

for (const changed of [false, true])
  test(`owner knowledge remains private and draft approval requires unchanged skills (changed=${changed})`, async (t) => {
    const { extra, repository, comment, calls, q, send, drain } = setup(
      t,
      "approval",
      false,
      false,
      false,
      true,
    );
    const configure = (body: string) => {
      extra.HEXYBOT_KNOWLEDGE = JSON.stringify({
        ownerId: 12,
        sources: {
          check: {
            kind: "skill",
            name: "safety",
            description: "Check boundaries",
            body,
            paths: ["src/"],
            tasks: ["question", "work"],
          },
        },
        defaults: { a: "check" },
        repositories: { 7: {} },
      });
    };
    configure("Confirm empty input.");
    comment.body = "@hexybot ask Explain addition";
    send(true);
    await drain();
    assert.doesNotMatch(calls.goal, /Confirm empty input/);
    repository.private = true;
    comment.id++;
    comment.body = "@hexybot ask Explain subtraction";
    send(true);
    await drain();
    assert.match(calls.goal, /Confirm empty input/);
    assert.match(calls.messages.at(-1) ?? "", /Additional context.*Skill/);
    comment.id++;
    comment.body = "@hexybot fix";
    const id = send(true);
    assert.ok(id);
    await drain();
    assert.equal(q.get(id)?.status, "waiting");
    assert.match(calls.messages.at(-1) ?? "", /Additional context.*Skill/);
    assert.doesNotMatch(calls.messages.at(-1) ?? "", /Confirm empty input/);
    if (changed) configure("Confirm new semantics.");
    comment.id++;
    comment.body = "@hexybot approve " + q.sign(id);
    send(true);
    await drain();
    assert.equal(calls.drafts, changed ? 0 : 1);
    if (!changed) assert.match(calls.goal, /Confirm empty input/);
  });

test("owners pick a numbered clarification and the proposal binds the expanded text", async (t) => {
  const { q, calls, send, comment, drain } = setup(t);
  calls.answer = "clarify";
  calls.choices = ["Return null", "Throw an error"];
  const id = send();
  assert.ok(id);
  await drain();
  assert.match(calls.messages[0] ?? "", /1\. Return null/);
  assert.ok(
    calls.messages[0]?.includes(["```text", `@hexybot answer ${q.sign(id)}`, "```"].join("\n")),
  );
  comment.body = "@hexybot answer " + q.sign(id) + " 2";
  calls.answer = "accept";
  calls.choices = undefined;
  send(true);
  await drain();
  const proposal = q.list("waiting")[0];
  assert.ok(proposal);
  assert.equal(q.get(String(proposal.id))?.payload.answer, "Throw an error");
});
test("owner annotations reference a numbered plan step and require a fresh approval", async (t) => {
  const { q, calls, send, comment, drain } = setup(t, "approval", false, false, false, true);
  calls.message = "1. Add test 2. Fix parser";
  comment.body = "@hexybot plan Update parser";
  const id = send(true);
  assert.ok(id);
  await drain();
  comment.id++;
  comment.body = "@hexybot implement-plan " + q.sign(id) + " step 2 Preserve whitespace";
  const proposed = send(true);
  assert.ok(proposed);
  await drain();
  assert.match(String(q.get(proposed)?.payload.instruction), /Preserve whitespace/);
  assert.equal(q.get(proposed)?.status, "waiting");
  assert.equal(calls.drafts, 0);
});

for (const exists of [true, false])
  test(
    "interrupted approval with changed knowledge reconciles only an existing branch " + exists,
    async (t) => {
      const { q, repository, comment, send, drain, extra, calls } = setup(t, "approval");
      repository.private = true;
      extra.HEXYBOT_KNOWLEDGE = JSON.stringify({
        ownerId: 12,
        repositories: { 7: {} },
        sources: { guide: { kind: "skill", builtin: "performance", tasks: ["work"] } },
        defaults: { guide: "guide" },
      });
      comment.body = "@hexybot fix";
      const id = send(true);
      assert.ok(id);
      await drain();
      comment.id++;
      comment.body = "@hexybot approve " + q.sign(id);
      calls.interrupt = true;
      send(true);
      await drain();
      assert.ok(calls.interruptedId);
      calls.interrupt = false;
      calls.branchExists = exists;
      delete extra.HEXYBOT_KNOWLEDGE;
      q.retry(calls.interruptedId);
      await drain();
      assert.equal(q.get(calls.interruptedId)?.status, exists ? "done" : "failed");
      assert.equal(calls.resumed, exists ? "f".repeat(40) : "");
      assert.equal(calls.drafts, Number(exists));
    },
  );

test("the optional plan checkbox and command share one proposal and preserve approval", async (t) => {
  const { q, send, calls, comment, drain, edit, planComment } = setup(
    t,
    "approval",
    false,
    false,
    false,
    true,
    false,
    false,
    true,
  );
  comment.body = "@hexybot plan Handle missing input";
  const plan = send(true);
  assert.ok(plan);
  await drain();
  const offer = planComment.body;
  assert.match(offer, /- \[ \] Prepare a proposal/);
  const checked = offer.replace("- [ ]", "- [x]");
  assert.equal(edit(checked, { id: 199, login: "outsider", type: "User" }), undefined);
  planComment.body = offer;
  assert.equal(edit(checked + "\nextra prose"), undefined);
  planComment.body = offer;
  const request = edit(checked);
  assert.ok(request);
  comment.id++;
  comment.body = "@hexybot implement-plan " + q.sign(plan);
  assert.equal(send(true), request);
  await drain();
  assert.equal(q.cost(), 2);
  assert.equal(q.list("waiting").length, 1);
  assert.equal(calls.drafts, 0);
});

test("clarification explains what an answer can start in automatic mode", async (t) => {
  const { send, calls, drain } = setup(t, "automatic");
  calls.answer = "clarify";
  calls.choices = ["Return null", "Throw an error"];
  assert.ok(send());
  await drain();
  assert.match(calls.messages[0] ?? "", /can queue a draft automatically/);
  assert.equal(calls.drafts, 0);
});

for (const change of ["issue", "base", "permission", "comment"]) {
  test(`a checked plan cannot spend or prepare a proposal after a changed ${change}`, async (t) => {
    const { q, send, calls, issue, comment, drain, edit, planComment } = setup(
      t,
      "approval",
      false,
      false,
      false,
      true,
      false,
      false,
      true,
    );
    comment.body = "@hexybot plan Handle missing input";
    assert.ok(send(true));
    await drain();
    assert.ok(edit(planComment.body.replace("- [ ]", "- [x]")));
    if (change === "issue") issue.body = "New scope";
    if (change === "base") calls.changed = true;
    if (change === "permission") calls.permission = "read";
    if (change === "comment") planComment.body = "Edited";
    await drain();
    assert.equal(q.cost(), 1);
    assert.equal(q.list("waiting").length, 0);
    assert.equal(calls.drafts, 0);
  });
}

test("plan offers need configured context", () => {
  assert.throws(
    () =>
      policy({
        ...config,
        mode: "approval",
        planCheckbox: true,
        paths: ["src/math.js"],
        image: `node@sha256:${"a".repeat(64)}`,
        check: ["node", "--test"],
      }),
    /contextPaths/,
  );
});

test("an unlabelled issue does not advertise automatic drafting after clarification", async (t) => {
  const { issue, send, calls, drain } = setup(t, "automatic");
  issue.labels = [];
  calls.answer = "clarify";
  assert.ok(send());
  await drain();
  assert.match(calls.messages[0] ?? "", /ask for approval/);
  assert.doesNotMatch(calls.messages[0] ?? "", /queue a draft automatically/);
});

test("the plan checkbox expires from publication and accepted requests survive queue delays", async (t) => {
  const { q, send, comment, drain, run, edit, planComment } = setup(
    t,
    "approval",
    false,
    false,
    false,
    true,
    false,
    false,
    true,
  );
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  comment.body = "@hexybot plan Handle missing input";
  assert.ok(send(true));
  assert.ok(await run());
  now += 25 * 60 * 60 * 1000;
  assert.ok(await run());
  const offer = planComment.body;
  now += 23 * 60 * 60 * 1000;
  const request = edit(offer.replace("- [ ]", "- [x]"));
  assert.ok(request);
  now += 2 * 60 * 60 * 1000;
  await drain();
  assert.equal(q.get(request)?.status, "waiting");
  planComment.body = offer;
  assert.equal(edit(offer.replace("- [ ]", "- [x]")), undefined);
});

test("the typed plan request can recover a failed checkbox job once", async (t) => {
  const { q, send, calls, comment, drain, edit, planComment } = setup(
    t,
    "approval",
    false,
    false,
    false,
    true,
    false,
    false,
    true,
  );
  comment.body = "@hexybot plan Handle missing input";
  const plan = send(true);
  assert.ok(plan);
  await drain();
  const request = edit(planComment.body.replace("- [ ]", "- [x]"));
  assert.ok(request);
  planComment.body = "Edited";
  await drain();
  assert.equal(q.get(request)?.status, "failed");
  comment.id++;
  comment.body = `@hexybot implement-plan ${q.sign(plan)}`;
  assert.equal(send(true), request);
  await drain();
  assert.equal(q.get(request)?.status, "waiting");
  assert.equal(q.cost(), 2);
  assert.equal(calls.drafts, 0);
});

test("a draft retains answers from both clarification rounds", async (t) => {
  const { q, calls, send, comment, drain } = setup(t);
  calls.answer = "clarify";
  send();
  await drain();
  for (const [verb, response, answer] of [
    ["answer", "clarify", " Preserve ordering"],
    ["answer", "accept", " Allow empty values"],
    ["approve", "accept", ""],
  ] as const) {
    comment.id++;
    comment.body = `@hexybot ${verb} ${q.sign(String(q.list("waiting")[0]?.id))}${answer}`;
    calls.answer = response;
    send(true);
    await drain();
  }
  assert.equal(calls.drafts, 1);
  assert.match(calls.goal, /Preserve ordering\nAllow empty values$/);
});

test("a held draft can be cancelled", (t) => {
  const { q } = setup(t);
  const id = q.enqueue("draft", { number: 5 }, "fixture");
  q.db.prepare("UPDATE work SET status='held' WHERE id=?").run(id);
  q.cancel(id);
  assert.equal(q.get(id)?.status, "cancelled");
});

test("a cancelled draft leaves a duplicate approval visibly failed", async (t) => {
  const { q, calls, send, comment, drain, run } = setup(t);
  const first = send();
  assert.ok(first);
  await drain();
  comment.body = `@hexybot approve ${q.sign(first)}`;
  send(true);
  await run();
  const draft = q.list("queued").find((row) => row.kind === "draft");
  assert.ok(draft);
  q.cancel(String(draft.id));
  comment.id++;
  comment.body = "@hexybot triage";
  const next = send(true);
  assert.ok(next);
  await drain();
  comment.id++;
  comment.body = `@hexybot approve ${q.sign(next)}`;
  send(true);
  await drain();
  assert.equal(calls.drafts, 0);
  assert.equal(q.get(next)?.status, "waiting");
  const failure = q.list("failed").find((row) => row.kind === "decision");
  assert.match(String(failure?.failure), /matching draft was cancelled/);
});

test("an owner can reject an old proposal after the base moves", async (t) => {
  const { q, calls, send, comment, drain } = setup(t);
  const id = send();
  assert.ok(id);
  await drain();
  calls.changed = true;
  comment.body = `@hexybot reject ${q.sign(id)}`;
  send(true);
  await drain();
  assert.equal(q.get(id)?.status, "rejected");
  assert.equal(calls.drafts, 0);
});

test("App token throttling and service outages are retryable", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  for (const request of [
    async () =>
      Response.json({ message: "You have exceeded a secondary rate limit." }, { status: 403 }),
    async () => {
      throw new TypeError("request failed");
    },
    async () => {
      throw new DOMException("timeout", "TimeoutError");
    },
  ]) {
    await assert.rejects(
      installationToken(policy(config), "comment", 25, pem, request),
      TransientRequestError,
    );
  }
  for (const status of [429, 503, 403]) {
    await assert.rejects(
      installationToken(
        policy(config),
        "comment",
        25,
        pem,
        async () => new Response(null, { status, headers: { "retry-after": "30" } }),
      ),
      TransientRequestError,
    );
  }
});

test("approval preserves diagnostics eligibility from triage", async (t) => {
  const overrides = {
    diagnostics: [
      {
        service: "trigger",
        prefix: "src/",
        required: false,
        endpoint: "https://fixture.invalid",
        tool: "read",
      },
    ],
  };
  const manual = setup(t, "approval", false, false, false, false, false, false, false, overrides);
  manual.repository.private = true;
  const id = manual.send();
  assert.ok(id);
  await manual.drain();
  manual.comment.body = `@hexybot approve ${manual.q.sign(id)}`;
  manual.send(true);
  await manual.drain();
  assert.equal(manual.calls.drafts, 1);
  assert.doesNotMatch(manual.calls.goal, /Untrusted diagnostics/);

  const auto = setup(t, "automatic", false, false, false, false, false, false, false, overrides);
  auto.repository.private = true;
  auto.send();
  await auto.drain();
  assert.equal(auto.calls.drafts, 1);
  assert.match(auto.calls.goal, /Untrusted diagnostics/);
});

test("draft handoff connects approval and verified tree to live GitHub checks", async (t) => {
  const { q, send, calls, comment, drain } = setup(t);
  const id = send();
  assert.ok(id);
  await drain();
  assert.match(dashboard(q, "unused", githubAdmin) ?? "", /Review proposal on GitHub/);
  comment.body = `@hexybot approve ${q.sign(id)}`;
  send(true);
  await drain();
  assert.equal(calls.drafts, 1);
  const retained = "a".repeat(40);
  q.db
    .prepare(
      "UPDATE work SET payload=json_set(json_remove(payload,'$.tree'),'$.draftOutcome.publication.tree',?) WHERE kind='draft'",
    )
    .run(retained);
  const html = dashboard(q, "unused", githubAdmin) ?? "";
  assert.match(html, /https:\/\/github.com\/org\/repo\/issues\/5#issuecomment-123/);
  assert.match(html, /https:\/\/github.com\/org\/repo\/pull\/33\/checks/);
  assert.ok(html.includes(`Verified tree <code>${retained}</code>`));
});

test("gateway triage acknowledges the issue and a draft acknowledges its exact approval", async (t) => {
  const { q, send, extra, comment, calls, drain } = setup(t);
  extra.HEXYBOT_REACTIONS = "true";
  const id = send();
  assert.ok(id);
  await drain();
  comment.body = `@hexybot approve ${q.sign(id)}`;
  send(true);
  await drain();
  assert.equal(calls.drafts, 1);
  assert.deepEqual(calls.reactions, [
    "POST /issues/5/reactions",
    "DELETE /issues/5/reactions/64",
    `POST /issues/comments/${comment.id}/reactions`,
    `DELETE /issues/comments/${comment.id}/reactions/64`,
  ]);
});

test("failed reaction removal preserves a gateway reply and the provider's retry deadline", async (t) => {
  for (const transient of [false, true]) {
    const { q, calls, extra, send, drain } = setup(t);
    extra.HEXYBOT_REACTIONS = "true";
    calls.failCleanup = true;
    if (transient) calls.retryAt = Date.now() + 120000;
    const id = send();
    assert.ok(id);
    await drain();
    assert.equal(calls.reactions.at(-1), "DELETE /issues/5/reactions/64");
    if (transient) {
      assert.equal(q.get(id)?.status, "queued");
      assert.equal(q.db.prepare("SELECT until FROM work WHERE id=?").get(id)?.until, calls.retryAt);
    } else {
      assert.equal(q.get(id)?.status, "waiting");
      assert.equal(calls.messages.length, 1);
    }
  }
});

test("redeploy recovers a saved draft once and fences the previous worker", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-resume-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const open = () => new Queue(join(dir, "state.sqlite"), policy(config), "x".repeat(40));
  const old = open();
  const id = old.enqueue("draft", { number: 42 }, "draft");
  const first = old.claim();
  assert.ok(first);
  old.save(first, "input", "patch");
  old.close();
  const q = open();
  t.after(() => q.close());
  assert.equal(q.claim(), undefined);
  const expire = () => q.db.prepare("UPDATE work SET until=0 WHERE id=?").run(id);
  expire();
  const resumed = q.claim();
  assert.ok(resumed);
  assert.equal(resumed.id, id);
  assert.equal(q.restore(resumed, "input"), "patch");
  assert.throws(() => q.finish(first, "done", {}));
  expire();
  assert.equal(q.claim(), undefined);
  assert.equal(q.get(id)?.status, "failed");
});

test("an interrupted write or notification needs inspection before retry", (t) => {
  const { q } = setup(t);
  for (const kind of ["comment", "notify", "draft"]) {
    const id = q.enqueue(kind, { number: 42 }, kind);
    const job = q.claim();
    assert.ok(job);
    if (kind === "comment") q.writeAttempt(job);
    if (kind === "draft") q.publishing(job);
    q.db.prepare("UPDATE work SET until=0 WHERE id=?").run(id);
    assert.equal(q.claim(), undefined);
    assert.match(String(q.list().find((row) => row.id === id)?.failure), /interrupted/i);
  }
});

test("expired work from a previous policy or untracked worker stays failed", (t) => {
  const { q } = setup(t);
  for (const scenario of ["policy", "legacy"]) {
    const id = q.enqueue("triage", { number: 42 }, scenario);
    assert.ok(q.claim());
    if (scenario === "policy") q.db.prepare("UPDATE work SET revision='old' WHERE id=?").run(id);
    else q.db.prepare("DELETE FROM work_recovery WHERE id=?").run(id);
    q.db.prepare("UPDATE work SET until=0 WHERE id=?").run(id);
    assert.equal(q.claim(), undefined);
    assert.equal(q.get(id)?.status, "failed");
  }
});
