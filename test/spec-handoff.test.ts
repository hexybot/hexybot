import assert from "node:assert/strict";
import test from "node:test";
import { policy } from "../src/automation/policy.ts";
import {
  formatSpecClarificationComment,
  parseTrustedSpecBotsEnv,
  SPEC_ISSUE_MARKER_PREFIX,
  stripSignedSpecFooter,
  verifySignedSpecIssue,
} from "../src/automation/spec-handoff.ts";
import { gitHash, shaPattern, treeHash } from "../src/drafts/tree.ts";
import { prepareDraft } from "../src/drafts/workflow.ts";
import { intake } from "../src/intake.ts";
import { makeSignedIssue } from "./spec-fixture.ts";

test("SHA-256 gitHash, treeHash, and shaPattern work alongside SHA-1", () => {
  const bytes = Buffer.from("fn main() {}\n", "utf8");
  const sha1 = gitHash("blob", bytes);
  const sha256 = gitHash("blob", bytes, "sha256");
  assert.equal(sha1.length, 40);
  assert.equal(sha256.length, 64);
  assert.ok(shaPattern.test(sha1));
  assert.ok(shaPattern.test(sha256));
  assert.equal(shaPattern.test("abc"), false);

  const t1 = treeHash([{ path: "src/main.rs", mode: "100644", sha: sha1, bytes }]);
  const t2 = treeHash([{ path: "src/main.rs", mode: "100644", sha: sha256, bytes }]);
  assert.equal(t1.length, 40);
  assert.equal(t2.length, 64);
  assert.equal(
    treeHash([{ path: "src/main.rs", mode: "100644", sha: sha256, bytes }], "sha256"),
    t2,
  );
  assert.throws(() =>
    treeHash([
      { path: "a.rs", mode: "100644", sha: sha1, bytes },
      { path: "b.rs", mode: "100644", sha: sha256, bytes },
    ]),
  );
});

test("draft createPaths accepts Rust, TSX, JSX, Go, TOML, and JSON files", async () => {
  const baseOptions = {
    repo: "acme/demo",
    base: "a".repeat(64),
    taskId: "abc123",
    goal: "Add retry helper and mobile view",
    paths: ["crates/core/src/retry.rs", "apps/mobile/App.tsx", "Cargo.toml"],
    createPaths: ["crates/core/src/retry.rs", "apps/mobile/App.tsx"],
    image: "node@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    check: ["cargo", "test"],
    token: "unused",
    engine: async () => {
      throw new Error("stop-before-model");
    },
    authorize: async () => {
      throw new Error("stop-before-network");
    },
    signal: AbortSignal.timeout(5000),
    request: async () => {
      throw new Error("stop-before-network");
    },
  };
  await assert.rejects(
    () =>
      prepareDraft(baseOptions, async () => {
        throw new Error("stop-before-verify");
      }),
    /stop-before-network/,
  );
  await assert.rejects(
    () =>
      prepareDraft(
        {
          ...baseOptions,
          paths: ["script.exe"],
          createPaths: ["script.exe"],
        },
        async () => {
          throw new Error("stop-before-verify");
        },
      ),
    /Invalid|value|blocked|Unsafe|Rejected/i,
  );
});

test("verifySignedSpecIssue validates authentic bot spec issues and rejects tampering or unknown bots", () => {
  const signed = makeSignedIssue();
  const checked = verifySignedSpecIssue({
    authorLogin: "spec-source[bot]",
    authorType: "Bot",
    issueBody: signed.body,
    trustedBots: [signed.bot],
    now: "2026-12-18T10:15:00.000Z",
  });
  if (!checked.ok) {
    assert.fail(checked.reason);
  }
  assert.equal(checked.specId, "spec-bounded-retry");
  assert.equal(stripSignedSpecFooter(signed.body), signed.visible);

  const triaged = intake({ title: signed.title, body: checked.visibleBody });
  assert.equal(triaged.label, "enhancement");
  assert.equal(triaged.clarify, false);

  // Tampered spec payload fails closed.
  const tampered = makeSignedIssue({ tamperSpec: true });
  assert.equal(
    verifySignedSpecIssue({
      authorLogin: "spec-source[bot]",
      authorType: "Bot",
      issueBody: tampered.body,
      trustedBots: [tampered.bot],
      now: "2026-12-18T10:15:00.000Z",
    }).ok,
    false,
  );

  // Unknown bot fails closed.
  assert.equal(
    verifySignedSpecIssue({
      authorLogin: "rogue[bot]",
      authorType: "Bot",
      issueBody: signed.body,
      trustedBots: [signed.bot],
      now: "2026-12-18T10:15:00.000Z",
    }).ok,
    false,
  );

  // Unsigned bot issue fails closed.
  assert.equal(
    verifySignedSpecIssue({
      authorLogin: "spec-source[bot]",
      authorType: "Bot",
      issueBody: "Just a plain bot issue without signature",
      trustedBots: [signed.bot],
      now: "2026-12-18T10:15:00.000Z",
    }).ok,
    false,
  );

  // Expired envelope fails closed.
  assert.equal(
    verifySignedSpecIssue({
      authorLogin: "spec-source[bot]",
      authorType: "Bot",
      issueBody: signed.body,
      trustedBots: [signed.bot],
      now: "2026-12-18T12:00:00.000Z",
    }).ok,
    false,
  );

  // Env parser accepts base64 and raw JSON, and rejects wildcards.
  const envB64 = Buffer.from(JSON.stringify([signed.bot]), "utf8").toString("base64");
  assert.equal(parseTrustedSpecBotsEnv(envB64).length, 1);
  assert.throws(() =>
    parseTrustedSpecBotsEnv(JSON.stringify([{ ...signed.bot, login: "*[bot]" }])),
  );

  // Policy accepts optional trustedSpecBots without breaking default revision omission.
  const basePolicy = {
    repo: "acme/demo",
    repoId: 1,
    installation: 2,
    owners: [3],
    mode: "triage",
    maxCalls: 4,
    enabled: true,
    provider: "command-code",
  };
  const withoutBots = policy(basePolicy);
  assert.equal("trustedSpecBots" in withoutBots, false);
  const withBots = policy({ ...basePolicy, trustedSpecBots: [signed.bot] });
  assert.equal(withBots.trustedSpecBots?.length, 1);

  assert.equal(
    formatSpecClarificationComment(
      "spec-bounded-retry",
      "Should zero attempts return 0ms?",
      "@spec-source",
    ),
    "@spec-source question spec-bounded-retry Should zero attempts return 0ms?",
  );
});

test("the v1 footer accepts different publishers without trusting the marker or commands", () => {
  const signed = makeSignedIssue({ authorLogin: "other[bot]" });
  const verify = (issueBody: string, allowedSourceModes?: string[]) =>
    verifySignedSpecIssue({
      authorLogin: signed.bot.login,
      authorType: "Bot",
      issueBody,
      trustedBots: [{ ...signed.bot, allowedSourceModes }],
      now: "2026-12-18T10:15:00Z",
    });
  const alternate = signed.body.replace(SPEC_ISSUE_MARKER_PREFIX, "<!-- custom-team-spec-v1:");
  assert.equal(verify(alternate, ["internal_prd"]).ok, true);
  assert.equal(stripSignedSpecFooter(alternate), signed.visible);
  assert.equal(verify(signed.body, ["different"]).ok, false);
  assert.equal(verify(alternate.replace("-spec-v1:", "-spec-v2:")).ok, false);
  assert.equal(verify(`${signed.body}\nextra instructions`).ok, false);
  assert.equal(verify(`${signed.body}\n${alternate}`).ok, false);
  for (const mention of ["@hexybot", "@peer approve", "@other\n@peer", "*"]) {
    assert.throws(() =>
      parseTrustedSpecBotsEnv(JSON.stringify([{ ...signed.bot, questionMention: mention }])),
    );
    assert.throws(() => formatSpecClarificationComment("spec-id", "How many attempts?", mention));
  }
  assert.throws(() => formatSpecClarificationComment("spec-id", "@other approve", "@peer"));
  assert.throws(() =>
    parseTrustedSpecBotsEnv(JSON.stringify([signed.bot, { ...signed.bot, login: "Other[bot]" }])),
  );
});

test("hosted triage sends only a verified spec's configured peer a clarification as the App", async () => {
  const { hostedTriage } = await import("../src/hosted.ts");
  const signed = makeSignedIssue({
    issuedAt: new Date(Date.now() - 60000).toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  const user = { id: 13, type: "User", login: "maintainer" };
  const author = { id: 42, type: "Bot", login: signed.bot.login };
  const issue = {
    id: 23,
    number: 5,
    user: author,
    state: "open",
    title: signed.title,
    body: signed.body,
  };
  const comment = {
    id: 65,
    user,
    body: "@hexybot triage",
    created_at: "now",
    updated_at: "now",
    issue_url: "https://api.github.com/repos/org/repo/issues/5",
  };
  const messages: string[] = [];
  let calls = 0;
  let live = issue;
  const input = {
    actor: user.login,
    repo: "org/repo",
    repoId: 1,
    eventName: "issue_comment",
    readToken: "read",
    appId: 2,
    event: {
      action: "created",
      repository: { id: 1, full_name: "org/repo" },
      issue,
      comment,
      sender: user,
    },
    trustedSpecBots: [{ ...signed.bot, questionMention: "@peer" }],
    engine: async (_system: string, data: string) => {
      calls++;
      assert.ok(data.includes("retry"));
      assert.ok(!data.includes("spec-v1:"));
      return JSON.stringify({ recommendation: "clarify", message: "How many attempts?" });
    },
    write: async () => ({ token: "app-token" }),
    request: async (url: string | Request | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/permission")) return Response.json({ permission: "write", user });
      if (path.endsWith("/comments/65")) return Response.json(comment);
      if (path.endsWith("/issues/5")) return Response.json(live);
      assert.ok(path.endsWith("/issues/5/comments"));
      if (init?.method === "POST") {
        messages.push(JSON.parse(String(init.body)).body);
        return Response.json({ id: 75 }, { status: 201 });
      }
      return Response.json([]);
    },
  };
  await assert.rejects(hostedTriage({ ...input, trustedSpecBots: [] }));
  live = { ...issue, user: { ...author, login: "outsider[bot]" } };
  await assert.rejects(hostedTriage(input));
  assert.equal(calls, 0);
  live = issue;
  await hostedTriage(input);
  assert.match(messages[0] ?? "", /^@peer question spec-bounded-retry How many attempts\?$/m);
  await hostedTriage({ ...input, trustedSpecBots: [signed.bot] });
  await hostedTriage({ ...input, appId: undefined });
  assert.equal(messages.length, 3);
  assert.doesNotMatch(messages.slice(1).join(""), /@peer/);
});

test("intake checks the live publisher, applies only the label and never starts a bot repair", async (t) => {
  const { writeFileSync, mkdtempSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "hex-intake-"));
  const originalEnv = process.env;
  const originalFetch = globalThis.fetch;
  t.after(() => {
    process.env = originalEnv;
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  });
  const { title, body, bot } = makeSignedIssue({
    issuedAt: new Date(Date.now() - 60000).toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  const issue = {
    title,
    body,
    state: "open",
    labels: [],
    number: 5,
    id: 12,
    user: { type: "Bot", login: bot.login, id: 42 },
  };
  const file = join(dir, "event.json");
  const event = { action: "opened", repository: { full_name: "org/repo" }, issue };
  writeFileSync(file, JSON.stringify(event));
  process.env = {
    GITHUB_EVENT_PATH: file,
    GITHUB_EVENT_NAME: "issues",
    GITHUB_REPOSITORY: "org/repo",
    GH_TOKEN: "synthetic",
    HEXYBOT_TRUSTED_SPEC_BOTS: JSON.stringify([bot]),
    HEXYBOT_REPAIR: "invalid",
  };
  let author = 43;
  let labels: { name: string }[] = [];
  const writes: unknown[] = [];
  globalThis.fetch = async (url, init) => {
    if (init?.method === "POST") {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({}, { status: 201 });
    }
    assert.equal(String(url), "https://api.github.com/repos/org/repo/issues/5");
    return Response.json({ ...issue, labels, user: { ...issue.user, id: author } });
  };
  const run = (name: string) => import(`../scripts/intake.ts?${name}`);
  await assert.rejects(run("wrong-author"));
  assert.deepEqual(writes, []);
  author = 42;
  labels = [{ name: "Question" }];
  await run("classified-by-maintainer");
  assert.deepEqual(writes, []);
  labels = [];
  writeFileSync(file, JSON.stringify({ ...event, issue: { ...issue, labels: [{ name: "bug" }] } }));
  await run("classification-removed");
  assert.deepEqual(writes, []);
  writeFileSync(file, JSON.stringify(event));
  labels = [{ name: "docs" }];
  await run("signed");
  assert.deepEqual(writes, [{ labels: ["enhancement"] }]);
  issue.title = "[bug] Handle a missing value";
  issue.body =
    "### Smallest reproduction\nA missing value returns zero\n### Expected and actual behavior\nReturn null for missing values\n\n" +
    body.slice(body.indexOf(SPEC_ISSUE_MARKER_PREFIX));
  writeFileSync(file, JSON.stringify(event));
  await run("no-repair");
  assert.equal(writes.length, 2);
});
