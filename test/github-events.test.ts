import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { dashboard, githubAdmin } from "../src/automation/dashboard.ts";
import { repositoryGateway } from "../src/automation/gateway.ts";
import { multiGateway } from "../src/automation/multi-gateway.ts";
import { policy } from "../src/automation/policy.ts";
import { Queue } from "../src/automation/queue.ts";
import { work } from "../src/automation/service.ts";
import { nativeIntake } from "../src/native-intake.ts";
import { relay } from "../src/relay.ts";

const secret = "synthetic".repeat(5);
const env = {
  HEXYBOT_WEBHOOK_SECRET: secret,
  HEXYBOT_APP_ID: "44",
  HEXYBOT_PRIVATE_KEY: "fake",
  HEXYBOT_STATE_SECRET: "s".repeat(36),
  CMD_API_KEY: "fake",
};
const config = {
  enabled: true,
  mode: "triage",
  repo: "org/web",
  repoId: 2,
  installation: 7,
  owners: [1],
  maxCalls: 2,
};
const scope = { installation: { id: 7 }, repository: { id: 2, full_name: "org/web" } };
function delivery(url: string, event: string, data: unknown, key = secret) {
  const body = JSON.stringify(data);
  return new Request(url, {
    method: "POST",
    body,
    headers: {
      "x-github-event": event,
      "x-hub-signature-256": "sha256=" + createHmac("sha256", key).update(body).digest("hex"),
    },
  });
}
async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return async (event: string, data: unknown, key = secret) =>
    (await fetch(delivery(`http://127.0.0.1:${addr.port}/github`, event, data, key))).status;
}
async function gateways(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "hexy-hooks-"));
  const q = new Queue(join(dir, "one.db"), policy(config), env.HEXYBOT_STATE_SECRET);
  const single = repositoryGateway(q, () => true, env);
  const server = createServer(single.handle);
  writeFileSync(join(dir, "web.json"), JSON.stringify(config));
  const group = multiGateway(dir, dir, {
    ...env,
    HEXYBOT_REPO_WEB__HEXYBOT_STATE_SECRET: env.HEXYBOT_STATE_SECRET,
    HEXYBOT_REPO_WEB__CMD_API_KEY: "fake",
  });
  t.after(async () => {
    await group.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await single.stop();
    q.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const shared = group.queues[0];
  assert.ok(shared);
  return [
    { q, send: await listen(server) },
    { q: shared, send: await listen(group.server) },
  ];
}
// All editions in github/docs/src/webhooks/data at 92b5c4d58ad626ce9babb7aef4e37f687f76f1ca,
// plus App picker aliases and invented event names.
// Keep these fixtures independent of the router so a new default can't hide regressions.
const ignored = `
branch_protection_configuration branch_protection_rule code_scanning_analysis commit_comment
create custom_property custom_property_values delete deploy_key deployment
deployment_protection_rule deployment_review deployment_status discussion discussion_comment
fork github_app_authorization gollum label marketplace_purchase member membership merge_group
milestone org_block organization package page_build personal_access_token_request ping project
project_card project_column projects_v2 projects_v2_item projects_v2_status_update public
registry_package release repository_advisory repository_dispatch repository_import
repository_ruleset repository_vulnerability_alert secret_scanning_alert
secret_scanning_alert_location secret_scanning_custom_pattern secret_scanning_scan
security_advisory security_and_analysis sponsorship star team team_add watch workflow_dispatch
bypass_request_secret_scanning cache_sync dismissal_request_license_compliance enterprise
exemption_request_push_ruleset organization_custom_property organization_custom_property_values
secret_scanning_public_monitoring_alert user
merge_queue_entry dismissal_request_code_scanning dismissal_request_dependabot
dismissal_request_secret_scanning exemption_request_secret_scanning
commit_comment_future pull_request_review_future future_event __proto__ constructor
`
  .trim()
  .split(/\s+/);
const handled: Record<string, object> = {
  installation: { installation: scope.installation, action: "created" },
  installation_repositories: {
    installation: scope.installation,
    action: "added",
    repositories_added: [],
  },
  installation_target: { installation: scope.installation, action: "renamed", account: { id: 5 } },
  meta: { action: "deleted", hook_id: 88, hook: { id: 88, type: "App" } },
  issues: {
    ...scope,
    action: "closed",
    issue: { number: 3, user: { id: 1, type: "User" }, state: "closed" },
  },
  issue_comment: {
    ...scope,
    action: "deleted",
    issue: { number: 3, user: { id: 1, type: "User" }, state: "closed" },
  },
  issue_dependencies: {
    ...scope,
    action: "blocked_by_added",
    blocked_issue: { number: 3 },
    blocking_issue: { number: 4 },
  },
  issue_relates_to: { ...scope, action: "relates_to_removed", issue: { number: 3 } },
  sub_issues: {
    ...scope,
    action: "parent_issue_added",
    parent_issue: { number: 4 },
    sub_issue: { number: 3 },
  },
  pull_request: { ...scope, action: "opened", pull_request: { number: 3 } },
  pull_request_review: { ...scope, action: "submitted", pull_request: { number: 3 } },
  pull_request_review_thread: { ...scope, action: "resolved", pull_request: { number: 3 } },
  pull_request_review_comment: { ...scope, action: "created", pull_request: { number: 3 } },
  check_run: { ...scope, action: "completed", check_run: { head_sha: "a".repeat(40) } },
  check_suite: { ...scope, action: "completed", check_suite: { head_sha: "a".repeat(40) } },
  status: { ...scope, sha: "a".repeat(40) },
  push: { ...scope, after: "a".repeat(40) },
  workflow_job: { ...scope, action: "completed", workflow_job: { head_sha: "a".repeat(40) } },
  workflow_run: { ...scope, action: "requested", workflow_run: { head_sha: "a".repeat(40) } },
  repository: { ...scope, action: "edited" },
  dependabot_alert: {
    ...scope,
    action: "created",
    alert: { number: 72, summary: "private-alert-sentinel" },
  },
  code_scanning_alert: {
    ...scope,
    action: "fixed",
    alert: { number: 10, description: "private-alert-sentinel" },
  },
};
test("all GitHub deliveries are safe on both gateways, the relay and native intake", async (t) => {
  const gatewaysUnderTest = await gateways(t);
  const fixtures: [string, object][] = [
    ...ignored.map((e): [string, object] => [e, { action: "deleted" }]),
    ...Object.entries(handled),
  ];
  const errors: string[] = [];
  for (const [event, data] of fixtures) {
    const request = () => delivery("https://example.test/github", event, data);
    assert.equal((await relay(request(), env)).status, 204, event);
    assert.equal(
      (
        await nativeIntake(request(), {
          ...env,
          RECEIPTS: { getByName: () => assert.fail("unexpected receipt") },
        })
      ).status,
      204,
      event,
    );
    for (const { send, q } of gatewaysUnderTest) {
      const status = await send(event, data);
      if (
        status !==
        (ignored.includes(event) || event === "meta" || event === "issue_comment" ? 204 : 202)
      )
        errors.push(event);
      if (ignored.includes(event)) assert.equal(q.stopped(), false);
      assert.deepEqual(q.list(), []);
    }
  }
  assert.deepEqual([...new Set(errors)], []);
});
test("irrelevant events bypass routing only after signature verification", async (t) => {
  const setTimeout = t.mock.method(globalThis, "setTimeout");
  for (const { send, q } of await gateways(t)) {
    const claims = t.mock.method(q, "claim");
    const timerCount = () => setTimeout.mock.calls.filter((c) => c.arguments[1] === 250).length;
    const timersBefore = timerCount();
    const fake = {
      ...scope,
      action: "deleted",
      repositories_removed: [{ id: 2 }],
      issue: { number: 3 },
      comment: { body: "@hexybot triage" },
    };
    assert.equal(await send("future_event", fake, "bad"), 400);
    assert.equal(await send("unknown", fake), 204);
    assert.equal(await send("installation", fake), 204);
    assert.equal(await send("installation_repositories", { ...fake, action: "removed" }), 204);
    assert.equal(
      await send("repository", { ...scope, action: "deleted", issue: { number: 3 } }),
      204,
    );
    assert.equal(
      await send("workflow_job", {
        ...scope,
        repository: { id: 53, full_name: "org/unknown" },
        action: "completed",
        workflow_job: { head_sha: "b".repeat(40) },
      }),
      204,
    );
    assert.equal(
      await send("dependabot_alert", {
        ...scope,
        repository: { id: 2, full_name: "other/repo" },
        action: "created",
        alert: { number: 5 },
      }),
      400,
    );
    assert.equal(
      await send("future_event", { installation: null, repository: "no repository" }),
      204,
    );
    assert.equal(await send("pull_request_review_future", {}), 204);
    assert.equal(
      await send("meta", { action: "deleted", hook_id: 7, hook: { id: 7, type: "Repository" } }),
      204,
    );
    assert.equal(await send("issues", { action: "opened", ...scope }), 400);
    assert.equal(await send("issue_comment", { ...scope, action: "future" }), 204);
    for (const [event, body] of Object.entries(handled)) {
      assert.equal(await send(event, { ...body, action: "future-action" }), 204, event);
    }
    assert.equal(await send("installation", { installation: { id: 98 }, action: "suspend" }), 204);
    assert.equal(claims.mock.callCount(), 0);
    assert.equal(timerCount(), timersBefore);
    assert.deepEqual(q.notices(), []);
    assert.equal(q.stopped(), false);
    assert.deepEqual(q.list(), []);
  }
});
test("alerts stay private and bounded, lifecycle changes stop the matching queue", async (t) => {
  for (const { send, q } of await gateways(t)) {
    for (const name of ["dependabot_alert", "code_scanning_alert"]) {
      assert.equal(await send(name, handled[name]), 202);
      assert.equal(await send(name, handled[name]), 202);
    }
    assert.equal(q.notices().length, 2);
    for (const [action, updated_at] of [
      ["fixed", "2026-12-18T00:00:00Z"],
      ["created", "2026-12-17T00:00:00Z"],
    ])
      await send("dependabot_alert", { ...scope, action, alert: { number: 72, updated_at } });
    assert.equal(q.notices().find((n) => n.subject === 72)?.action, "fixed");
    const html = dashboard(q, secret, githubAdmin, { admin: true }) ?? "";
    assert.match(html, /dependabot_alert #72/);
    assert.doesNotMatch(html, /private-alert-sentinel/);
    assert.doesNotMatch(dashboard(q, secret, githubAdmin) ?? "", /dependabot_alert/);
    assert.doesNotMatch(JSON.stringify(q.notices()), /private-alert-sentinel/);
    assert.deepEqual(
      q
        .notices()
        .map((r) => Number(r.subject))
        .sort(),
      [10, 72],
    );
    assert.equal(
      await send("dependabot_alert", { ...scope, action: "future", alert: { number: 1 } }),
      204,
    );
    for (let i = 1; i <= 24; i++)
      await send("dependabot_alert", { ...scope, action: "fixed", alert: { number: i } });
    assert.equal(q.notices().length, 20);
    assert.equal(await send("repository", { ...scope, action: "archived" }, "bad"), 400);
    assert.equal(q.stopped(), false);
    q.db.exec(
      "CREATE TRIGGER fail_notice BEFORE INSERT ON github_notices BEGIN SELECT RAISE(ABORT,'test'); END;",
    );
    assert.equal(await send("repository", { ...scope, action: "archived" }), 400);
    assert.equal(q.stopped(), false);
    q.db.exec("DROP TRIGGER fail_notice");
    assert.equal(await send("repository", { ...scope, action: "archived" }), 202);
    assert.equal(q.stopped(), true);
    await send("repository", { ...scope, action: "unarchived" });
    assert.equal(q.stopped(), true);
    q.purge();
    assert.deepEqual(q.notices(), []);
  }
});

test("a lifecycle pause revokes running work even if an operator resumes", async (t) => {
  const [gateway] = await gateways(t);
  assert.ok(gateway);
  const { q, send } = gateway;
  const id = q.enqueue("triage", { number: 12 }, "running");
  let release: (value: string) => void = () => assert.fail("token promise missing");
  const token = new Promise<string>((resolve) => {
    release = resolve;
  });
  const fetchMock = t.mock.fn<typeof fetch>(async () => Response.json({}));
  const active = work(q, {
    token: () => token,
    appId: 44,
    engine: async () => assert.fail("unexpected model call"),
    request: fetchMock,
  });
  assert.equal(q.get(id)?.status, "running");
  assert.equal(await send("repository", { ...scope, action: "archived" }), 202);
  q.start();
  release("fake");
  await active;
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(q.get(id)?.status, "failed");
});

test("App inspection distinguishes requested permissions from active grants and never prints hook details", async () => {
  const { inspectApp } = await import("../src/automation/app-inspection.ts");
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const credentials = {
    ...env,
    HEXYBOT_PRIVATE_KEY: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  };
  const permissions = {
    metadata: "read",
    issues: "write",
    contents: "write",
    actions: "write",
    checks: "write",
    statuses: "read",
    members: "read",
  };
  const installation = {
    id: 7,
    app_id: 44,
    suspended_at: null,
    permissions: { metadata: "read", issues: "read", checks: "read" },
    events: [],
  };
  const request: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, "error");
    assert.equal(init?.method ?? "GET", "GET");
    assert.match(new Headers(init?.headers).get("authorization") ?? "", /^Bearer [\w.-]+$/);
    switch (String(url)) {
      case "https://api.github.com/app":
        return Response.json({
          id: 44,
          slug: "pilot-engineer",
          permissions,
          events: ["issues", "issue_comment", "label"],
        });
      case "https://api.github.com/repos/org/web/installation":
        return Response.json(installation);
      case "https://api.github.com/app/hook/config":
        return Response.json({
          url: "https://private.example/github",
          secret: "private",
          content_type: "json",
          insecure_ssl: "0",
        });
      default:
        return assert.fail("unexpected request");
    }
  };
  await assert.rejects(
    inspectApp(policy(config), { ...credentials, HEXYBOT_APP_SLUG: "other-app" }, request),
  );
  const result = await inspectApp(
    policy(config),
    { ...credentials, HEXYBOT_APP_SLUG: "pilot-engineer" },
    request,
  );
  assert.deepEqual(result.requestedBeyondGrant, [
    "actions",
    "checks",
    "contents",
    "issues",
    "members",
    "statuses",
  ]);
  assert.deepEqual(result.missingEvents, [
    "issue_dependencies",
    "issue_relates_to",
    "sub_issues",
    "pull_request",
    "pull_request_review",
    "pull_request_review_thread",
    "pull_request_review_comment",
    "check_run",
    "check_suite",
    "push",
    "status",
    "workflow_job",
    "workflow_run",
    "repository",
    "dependabot_alert",
    "code_scanning_alert",
    "installation_target",
    "meta",
  ]);
  assert.equal(result.repositoryIdVerified, false);
  assert.deepEqual(result.extraEvents, ["label"]);
  assert.deepEqual(result.installationEvents, []);
  assert.deepEqual(result.missingGatewayPermissions, ["contents", "issues"]);
  assert.equal(result.webhook.https, true);
  assert.doesNotMatch(JSON.stringify(result), /private|Bearer/);
  installation.id = 8;
  await assert.rejects(inspectApp(policy(config), credentials, request));
});
