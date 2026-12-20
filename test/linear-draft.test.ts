import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { RegressionObserved } from "../src/drafts/sandbox.ts";
import { AppInstallationAccessError } from "../src/github/app.ts";
import { linearDraft } from "../src/linear-draft.ts";
import { OutputLimitError } from "../src/review.ts";

const pem = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ format: "pem", type: "pkcs8" })
  .toString();
function fixture() {
  const owner = { id: 9, login: "owner", type: "User" };
  const policy = {
    repo: "example/repo",
    repoId: 7,
    installation: 3,
    owners: [9, 10],
    enabled: true,
    mode: "approval",
    maxCalls: 1,
    paths: ["src/min.js"],
    contextPaths: ["src/values.js"],
    image: "node@sha256:" + "a".repeat(64),
    check: ["node", "--test"],
  };
  const config = {
    issue: "ticket",
    branch: "main",
    policy,
    selectedFilesOnly: true,
    linear: { tenant: "org", scope: "team", states: ["ready"], teamVisibility: "public" },
    qaEvidence: "Minimum must select the lower number.",
  };
  const state = {
    writes: 0,
    revoked: 0,
    revokeStatus: 204,
    reads: 0,
    userId: 9,
    collaboratorId: 9,
    taskId: "",
    private: true,
    visibility: "public",
    beforeWrite: () => {},
  };
  const request: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (String(url) === "https://api.linear.app/graphql") {
      state.reads++;
      assert.equal(new Headers(init?.headers).get("authorization"), "tracker-secret");
      return Response.json({
        data: {
          organization: { id: "org" },
          issue: {
            id: "ticket",
            title: "Fix minimum",
            description: "Private description",
            updatedAt: "one",
            archivedAt: null,
            trashed: false,
            team: { id: "team", visibility: state.visibility },
            state: { id: "ready", type: "backlog" },
          },
        },
      });
    }
    if (path === "/app/installations/3/access_tokens") {
      assert.equal(init?.method, "POST");
      assert.deepEqual(JSON.parse(String(init?.body)), {
        repository_ids: [7],
        permissions: { contents: "write", pull_requests: "write" },
      });
      state.writes++;
      return Response.json({ token: "publisher" }, { status: 201 });
    }
    if (path === "/installation/token") {
      assert.equal(init?.method, "DELETE");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer publisher");
      state.revoked++;
      return new Response(null, { status: state.revokeStatus });
    }
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer operator-secret");
    if (path === "/user") return Response.json({ ...owner, id: state.userId });
    if (path === "/repos/example/repo/collaborators/owner/permission")
      return Response.json({ permission: "write", user: { ...owner, id: state.collaboratorId } });
    if (path === "/repos/example/repo")
      return Response.json({
        id: 7,
        full_name: policy.repo,
        default_branch: "main",
        private: state.private,
        visibility: state.private ? "private" : "public",
      });
    if (path === "/repos/example/repo/commits/main") return Response.json({ sha: "b".repeat(40) });
    assert.fail(path);
  };
  const run = (approval?: string) =>
    linearDraft(config, approval, {
      env: {
        HEXYBOT_APP_ID: "42",
        HEXYBOT_APP_PRIVATE_KEY: pem,
        HEXYBOT_OPERATOR_TOKEN: "operator-secret",
        HEXYBOT_LINEAR_READ: "tracker-secret",
      },
      request,

      publish: async (opts) => {
        state.taskId = opts.taskId;
        assert.deepEqual(opts.buildPaths, ["src/min.js", "src/values.js"]);
        assert.deepEqual(opts.paths, ["src/min.js"]);
        state.beforeWrite();
        await opts.authorize();
        return { url: "https://github.com/example/repo/pull/1", tree: "f".repeat(40) };
      },
    });
  return { state, config, run };
}

test("local Linear preview binds selected files and publishes only on fresh approval", async () => {
  const { state, config, run } = fixture();
  const preview = await run();
  assert.deepEqual(preview.buildPaths, ["src/min.js", "src/values.js"]);
  assert.doesNotMatch(JSON.stringify(preview), /Private description|secret|lower number/);
  assert.equal(state.writes, 0);
  config.selectedFilesOnly = false;
  await assert.rejects(run(preview.approval));
  assert.equal(state.writes, 0);
  config.selectedFilesOnly = true;
  assert.ok((await run(preview.approval)).url);
  assert.equal(state.revoked, 1);
  state.beforeWrite = () => {
    state.visibility = "private";
  };
  await assert.rejects(run(preview.approval));
  assert.equal(state.revoked, 2);
});

test("local Linear draft rejects mismatched operator, public repo and unsafe scope before ticket read", async () => {
  for (const key of [
    "operator",
    "public",
    "directory",
    "create",
    "unknown",
    "projectTypo",
    "invalidOAuth",
  ]) {
    const { state, run, config } = fixture();
    if (key === "operator") state.userId = 10;
    if (key === "public") state.private = false;
    if (key === "directory") config.policy.contextPaths = ["src/"];
    if (key === "create") Object.assign(config.policy, { createPaths: config.policy.paths });
    if (key === "projectTypo") Object.assign(config.linear, { projectId: "other" });
    if (key === "invalidOAuth") Object.assign(config.linear, { oauth: "true" });
    if (key === "unknown") Object.assign(config, { selectedFileOnly: true });
    await assert.rejects(run());
    assert.equal(state.reads, 0);
    assert.equal(state.writes, 0);
  }
});

test("failed revocation warns without masking the published tree or the original failure", async (t) => {
  const { state, run } = fixture();
  const warnings: string[] = [];
  t.mock.method(console, "warn", (message: string) => warnings.push(message));
  const { approval } = await run();
  state.revokeStatus = 503;
  const result = await run(approval);
  assert.equal(result.url, "https://github.com/example/repo/pull/1");
  assert.equal(result.tree, "f".repeat(40));
  const original = new Error("private failure");
  state.beforeWrite = () => {
    throw original;
  };
  await assert.rejects(run(approval), (e) => e === original);
  assert.equal(state.revoked, 2);
  assert.equal(warnings.length, 2);
  for (const message of warnings) {
    assert.match(message, /revocation unconfirmed/);
    assert.doesNotMatch(message, /publisher|secret|private failure/);
  }
});

test("operator diagnostics distinguish failures without exposing private error text", async () => {
  const { linearDraftDiagnostic } = await import("../src/linear-draft.ts");
  const errors = [
    new AppInstallationAccessError(403, {}),
    new OutputLimitError("secret"),
    new RegressionObserved("secret"),
    new Error("secret"),
  ];
  const labels = errors.map(linearDraftDiagnostic);
  assert.equal(new Set(labels).size, errors.length);
  assert.doesNotMatch(labels.join(" "), /secret/);
});

test("enrolled operators share a recovery branch but cannot reuse approvals", async () => {
  const { state, run, config } = fixture();
  const first = await run();
  state.userId = state.collaboratorId = 10;
  const second = await run();
  assert.notEqual(first.approval, second.approval);
  await assert.rejects(run(first.approval));
  assert.equal(state.writes, 0);
  await run(second.approval);
  assert.equal(first.recoveryBranch, "hexybot/draft-" + state.taskId);
  assert.equal(second.recoveryBranch, first.recoveryBranch);
  config.selectedFilesOnly = false;
  assert.notEqual((await run()).recoveryBranch, first.recoveryBranch);
});
