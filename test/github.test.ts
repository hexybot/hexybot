import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshot } from "../src/core.ts";
import { GitHub } from "../src/github.ts";
import { phase } from "../src/phases.ts";

const repo = "example/project";
const head = "a".repeat(40);
const base = "b".repeat(40);
const user = { login: "maintainer", type: "User", id: 8 };
const stamp = "2026-01-01T00:00:00Z";
const command = {
  id: 23,
  user,
  body: "/hexybot review",
  created_at: stamp,
  updated_at: stamp,
  issue_url: `https://api.github.com/repos/${repo}/issues/7`,
};
const ctx = {
  repo,
  actor: user.login,
  triggeringActor: user.login,
  event: {
    action: "created",
    repository: {
      full_name: repo,
      id: 12,
      owner: { id: 41 },
      private: true,
      default_branch: "main",
    },
    issue: { number: 7, pull_request: {} },
    comment: command,
    sender: user,
  },
};
const branch = {
  repo: { full_name: repo, id: 12, owner: { id: 41 }, private: true, default_branch: "main" },
};
const pull = {
  number: 7,
  state: "open",
  head: { ...branch, ref: "feature", sha: head },
  base: { ...branch, ref: "main", sha: base },
  changed_files: 1,
};
const auth = { number: 7, commentId: 23, head, base };

function fixture(appId?: number) {
  let posts = 0;
  const state = {
    pull: { ...pull } as typeof pull & { body?: string; draft?: boolean },
    patches: [] as unknown[],
    afterRead: () => {},
    edit: command,
    permission: "write",
    files: [{ filename: "a.ts", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+test" }],
    comments: [] as unknown[],
    reviews: [] as unknown[],
    reviewWrites: [] as unknown[],
    afterReviews: () => {},
    afterFiles: () => {},
  };
  const wire: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(init?.redirect, "error");
    assert.equal(
      new Headers(init?.headers).get("authorization"),
      appId && (init?.method === "POST" || init?.method === "PATCH")
        ? "Bearer app-token"
        : "Bearer synthetic",
    );
    const path = url.pathname.replace(`/repos/${repo}`, "");
    switch (path) {
      case "/collaborators/maintainer/permission":
        return Response.json({ permission: state.permission, user });
      case "/issues/comments/23":
      case "/issues/comments/24":
        return Response.json(state.edit);
      case "/pulls/7": {
        if (init?.method === "PATCH") {
          const change = JSON.parse(String(init.body));
          state.patches.push(change);
          state.pull.body = change.body;
        }
        const response = Response.json(state.pull);
        state.afterRead();
        return response;
      }
      case `/compare/${"c".repeat(40)}...${head}`:
        return Response.json({ status: "ahead", files: [{ filename: "other.ts" }] });
      case "/pulls/7/files":
        state.afterFiles();
        return Response.json(state.files);
      case "/pulls/7/reviews":
        if (init?.method === "POST") {
          const data = JSON.parse(String(init.body));
          state.reviewWrites.push(data);
          state.reviews.push({ ...data, user: { id: 456, type: "Bot" }, state: "COMMENTED" });
          throw new Error("lost response");
        }
        state.afterReviews();
        return Response.json(state.reviews);
      case "/issues/7/comments":
        if (init?.method === "POST") {
          posts++;
          const { body } = JSON.parse(String(init.body));
          state.comments.push({
            body,
            user: {
              login: appId ? "hexybot[bot]" : "github-actions[bot]",
              type: "Bot",
              id: 41898282,
            },
            ...(appId && { performed_via_github_app: { id: appId } }),
          });
          throw new Error("synthetic connection loss after commit");
        }
        return Response.json(state.comments);
      default:
        throw new Error("unexpected mocked request");
    }
  };
  const client = new GitHub(
    "synthetic",
    wire,
    appId ? { id: appId, token: async () => "app-token" } : undefined,
  );
  return { state, client, wire, posts: () => posts };
}

test("authorizes the exact created comment and snapshots the complete pinned PR", async () => {
  const { client } = fixture();
  assert.deepEqual(await client.authorize(ctx), auth);
  assert.deepEqual(await client.files(ctx, auth), [
    { path: "a.ts", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+test" },
  ]);
});

test("rejects unauthorized reruns, edited comments and fork heads", async () => {
  const { client, state } = fixture();
  await assert.rejects(client.authorize({ ...ctx, triggeringActor: "outsider" }));
  state.edit = { ...command, updated_at: "2026-01-02T00:00:00Z" };
  await assert.rejects(client.authorize(ctx));
  state.edit = command;
  state.pull = { ...pull, head: { ...pull.head, repo: { ...branch.repo, id: 999 } } };
  await assert.rejects(client.authorize(ctx));
});

test("rejects incomplete file data and a head that drifts during listing", async () => {
  const { client, state } = fixture();
  const files = state.files;
  state.files = [];
  await assert.rejects(client.files(ctx, auth));
  state.files = files;
  state.afterFiles = () => {
    state.pull = { ...pull, head: { ...pull.head, sha: "c".repeat(40) } };
  };
  await assert.rejects(client.files(ctx, auth));
});

test("reconciles a lost POST response and deduplicates a replay", async () => {
  const { client, posts, state } = fixture();
  await client.publish(ctx, auth, "Review");
  await client.publish(ctx, auth, "Review");
  assert.equal(posts(), 1);
  state.permission = "read";
  await assert.rejects(client.publish(ctx, auth, "Review"));
});

test("rejects nonexact commands and events for a different repository", async () => {
  const { client } = fixture();
  for (const body of ["/hexybot review ", "> /hexybot review", "/hexybot review extra"]) {
    await assert.rejects(
      client.authorize({
        ...ctx,
        event: { ...ctx.event, comment: { ...command, body } },
      }),
    );
  }
  await assert.rejects(
    client.authorize({
      ...ctx,
      event: { ...ctx.event, repository: { full_name: "other/project", id: 12 } },
    }),
  );
});

test("a copied marker from a human does not suppress publishing", async () => {
  const { client, posts, state } = fixture();
  state.comments.push({
    user,
    body: `Review\n\n<!-- hexybot-review:23:${head}:${base} -->`,
  });
  await client.publish(ctx, auth, "Review");
  assert.equal(posts(), 1);
});

if (process.env.TEST_DIST)
  test("bundled Action reviews a synthetic PR with separate tokens", async () => {
    const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "hex-dist-"));
    const event = join(dir, "event.json");
    const output = join(dir, "output");
    writeFileSync(event, JSON.stringify(ctx.event));
    const original = globalThis.fetch;
    const originalEnv = process.env;
    const posted: string[] = [];
    const scope = {
      repository: "12/example",
      prefix: "repo",
      platform: "linux",
      paths: ["a.ts", "caller.ts"],
      tree: base,
      policy: "c".repeat(64),
      engine: "d".repeat(64),
      parser: "e".repeat(64),
    };
    const { context } = await import("../src/quality/graph.ts");
    const { createHash } = await import("node:crypto");
    const graph = JSON.stringify({
      key: context(scope).key,
      nodes: [
        { path: "a.ts", name: "feature", start: 1, end: 1 },
        { path: "caller.ts", name: "callFeature", start: 1, end: 3 },
      ],
      edges: [{ from: 1, to: 0, line: 2 }],
    });
    const contents = JSON.stringify({ tree: base, blobs: [base, head], graph });
    const mapSettings = JSON.stringify({
      scope,
      repo,
      repositoryId: 12,
      checksum: createHash("sha256").update(contents).digest("hex"),
      map: { contents },
    });

    let billed = 0;
    let activeCommand = command;
    const errors: string[] = [];
    try {
      const run = async (step: string, input: Record<string, string>) => {
        process.env = {
          GITHUB_EVENT_NAME: "issue_comment",
          GITHUB_REPOSITORY: repo,
          GITHUB_REPOSITORY_ID: "12",
          GITHUB_REPOSITORY_OWNER_ID: "41",
          GITHUB_SHA: base,
          GITHUB_WORKFLOW_SHA: base,
          GITHUB_REF: "refs/heads/main",
          ...(step === "reason" ? {} : { HEXYBOT_ORG_READ_TOKEN: "org-policy" }),
          GITHUB_RUN_ID: "6",
          GITHUB_RUN_ATTEMPT: "1",
          GITHUB_ACTOR: ctx.actor,
          GITHUB_TRIGGERING_ACTOR: ctx.actor,
          GITHUB_EVENT_PATH: event,
          GITHUB_OUTPUT: output,
          INPUT_PHASE: step,
          INPUT_PROVIDER: "command-code",
          ...input,
        };
        writeFileSync(output, "");
        const entry = new URL("../dist/action/index.js", import.meta.url);
        entry.searchParams.set("phase", step + activeCommand.body);
        await import(entry.href);
        assert.deepEqual(errors, []);
        assert.ok(!process.exitCode);
        const outputs = readFileSync(output, "utf8").trim().split("\n");
        if (step === "prepare") assert.equal(outputs[0], "key=HEXYBOT_MODEL_KEY");
        return outputs.at(-1)?.split("=").slice(1).join("=") ?? "";
      };
      globalThis.fetch = async (url, init) => {
        const authHeader = new Headers(init?.headers).get("authorization");
        const stage = process.env.INPUT_PHASE;
        const target = new URL(String(url));
        if (authHeader === "Bearer scope-only") {
          assert.equal(stage, "reason");
          assert.equal(target.pathname, "/repos/" + repo);
          return Response.json(ctx.event.repository);
        }
        if (authHeader === "Bearer org-policy") {
          assert.notEqual(stage, "reason");
          assert.equal(target.hostname, "api.github.com");
          if (target.pathname === "/repos/example/.github")
            return Response.json({
              full_name: "example/.github",
              owner: { id: 41 },
              default_branch: "main",
            });
          if (target.pathname === "/repos/example/.github/git/ref/heads/main")
            return Response.json({ ref: "refs/heads/main", object: { type: "commit", sha: base } });
          assert.equal(target.pathname, "/repos/example/.github/contents/hexybot.json");
          assert.equal(target.searchParams.get("ref"), base);
          return Response.json({
            type: "file",
            encoding: "base64",
            content: Buffer.from(
              JSON.stringify({ ownerId: 41, repositories: { "12": { review: true } } }),
            ).toString("base64"),
          });
        }
        if (
          stage === "reason" &&
          target.hostname === "api.commandcode.ai" &&
          authHeader === "Bearer model"
        ) {
          billed++;
          assert.match(String(init?.body), /Existing discussion about empty input/);
          assert.doesNotMatch(String(init?.body), /org-policy|proposed-instructions/);
          if (activeCommand.body.includes("council")) {
            assert.match(String(init?.body), /callFeature/);
            assert.match(String(init?.body), /Confirm repeated sends/);
            assert.doesNotMatch(String(init?.body), /repo_prefix|linux|blobs/);
          }
          return Response.json({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    findings: [
                      {
                        path: "a.ts",
                        line: 1,
                        severity: "high",
                        title: "Test regression",
                        evidence: "The flag is unset",
                        suggestion: "Set it first",
                      },
                    ],
                  }),
                },
              },
            ],
          });
        }
        if (
          target.hostname === "api.github.com" &&
          authHeader === `Bearer ${stage}` &&
          stage !== "reason"
        ) {
          if (target.pathname === "/graphql") {
            assert.equal(stage, "prepare");
            return Response.json({
              data: {
                repository: {
                  pullRequest: {
                    headRefOid: head,
                    baseRefOid: base,
                    comments: {
                      nodes: [
                        {
                          body: "Existing discussion about empty input.",
                          bodyText: "Existing discussion about empty input.",
                          isMinimized: false,
                        },
                      ],
                    },
                  },
                },
              },
            });
          }
          if (target.pathname.endsWith("/permission"))
            return Response.json({ user, permission: "write" });
          if (target.pathname.endsWith("/issues/comments/23")) return Response.json(activeCommand);
          if (target.pathname.endsWith("/pulls/7"))
            return Response.json({
              ...pull,
              user,
              changed_files: activeCommand.body.includes("council") ? 1 : 2,
            });
          if (target.pathname.endsWith("/files") && activeCommand.body.includes("council"))
            return Response.json([
              { filename: "a.ts", patch: "@@ -1 +1 @@\n-old\n+new", additions: 1, deletions: 1 },
            ]);
          if (target.pathname.includes("/compare/") && stage === "prepare")
            return Response.json({ merge_base_commit: { commit: { tree: { sha: base } } } });
          if (target.pathname.endsWith("/files"))
            return Response.json([
              ...fixture().state.files,
              {
                filename: "hexybot.json",
                additions: 1,
                deletions: 0,
                patch: "@@ -0,0 +1 @@\n+proposed-instructions",
              },
            ]);
          if (target.pathname.endsWith("/comments")) {
            if (init?.method === "GET") return Response.json([]);
            if (stage === "publish") {
              posted.push(JSON.parse(String(init?.body)).body);
              return Response.json({ id: 4 }, { status: 201 });
            }
          }
        }
        errors.push("unexpected request");
        throw Error();
      };
      const packet = await run("prepare", { "INPUT_GITHUB-TOKEN": "prepare" });
      const report = await run("reason", { "INPUT_MODEL-KEY": "model", INPUT_PACKET: packet });
      await run("publish", { "INPUT_GITHUB-TOKEN": "publish", INPUT_REPORT: report });
      assert.equal(billed, 1);
      assert.equal(posted.length, 1);
      assert.match(posted[0] ?? "", /Test regression/);
      assert.doesNotMatch(posted[0] ?? "", /Existing discussion about empty input/);
      activeCommand = { ...command, body: "@hexybot review council" };
      writeFileSync(event, JSON.stringify({ ...ctx.event, comment: activeCommand }));
      const settings = {
        HEXYBOT_KNOWLEDGE: JSON.stringify({
          ownerId: 41,
          sources: {
            edge: {
              kind: "skill",
              name: "edge",
              description: "Check edge cases",
              body: "Confirm repeated sends",
            },
          },
          defaults: { a: "edge" },
          repositories: { 12: {} },
        }),
        HEXYBOT_COUNCIL: '["default","edge"]',
        HEXYBOT_REVIEW_PROFILES: JSON.stringify({
          edge: { provider: "command-code", model: "alt", secret: "HEXYBOT_MODEL_KEY_FAST" },
        }),
      };
      const evidence = await run("prepare", {
        ...settings,
        HEXYBOT_REVIEW_GRAPH: mapSettings,
        "INPUT_GITHUB-TOKEN": "prepare",
      });
      assert.match(readFileSync(output, "utf8"), /^lookup_keys=\[\]$/m);
      const votes = await run("reason", {
        ...settings,
        HEXYBOT_MODEL_KEY: "model",
        HEXYBOT_MODEL_KEY_FAST: "model",
        INPUT_PACKET: evidence,
        HEXYBOT_SCOPE_TOKEN: "scope-only",
      });
      await run("publish", { ...settings, "INPUT_GITHUB-TOKEN": "publish", INPUT_REPORT: votes });
      assert.equal(billed, 3);
      assert.equal(posted.length, 2);
      assert.match(posted[1] ?? "", /default.*edge/);
      assert.match(posted[1] ?? "", /Additional context.*Skill/);
      assert.doesNotMatch(posted[1] ?? "", /Confirm repeated sends/);
      assert.equal(posted[1]?.match(/Test regression/g)?.length, 1);
      const bot = { type: "Bot", login: "reviewer[bot]", id: 34 };
      activeCommand = { ...command, user: bot, body: "@hexybot review" };
      writeFileSync(event, JSON.stringify({ ...ctx.event, sender: bot, comment: activeCommand }));
      const peer = {
        GITHUB_ACTOR: bot.login,
        GITHUB_TRIGGERING_ACTOR: bot.login,
        HEXYBOT_BOT_ID: "87",
        HEXYBOT_REVIEW_BOTS: "[34]",
      };
      const diff = await run("prepare", { ...peer, "INPUT_GITHUB-TOKEN": "prepare" });
      const findings = await run("reason", {
        GITHUB_ACTOR: bot.login,
        "INPUT_MODEL-KEY": "model",
        INPUT_PACKET: diff,
      });
      await run("publish", { ...peer, "INPUT_GITHUB-TOKEN": "publish", INPUT_REPORT: findings });
      assert.equal(billed, 4);
      assert.equal(posted.length, 3);
      assert.match(posted[2] ?? "", /hexybot-review:peer-34:/);
    } finally {
      process.env = originalEnv;
      globalThis.fetch = original;
      rmSync(dir, { recursive: true, force: true });
    }
  });

test("publishes with the App token and confirms a lost response without posting twice", async () => {
  const { client, posts, state } = fixture(123);
  state.comments.push({
    user: { login: "other[bot]", type: "Bot" },
    performed_via_github_app: { id: 456 },
    body: `forged\n\n<!-- hexybot-review:23:${head}:${base} -->`,
  });
  await client.publish(ctx, auth, "Review");
  await client.publish(ctx, auth, "Review");
  assert.equal(posts(), 1);
});

test("inline reviews are advisory, pinned and reconcile lost responses by numeric bot identity", async () => {
  const { client, state, posts } = fixture(123);
  const context = { ...ctx, inlineBotId: 456 };
  const comments = [{ path: "a.ts", line: 1, side: "RIGHT" as const, body: "Check empty input." }];
  const body = `Review\n\n<!-- hexybot-review:23:${head}:${base} -->`;
  state.reviews.push({ user: { type: "Bot", id: 777 }, state: "COMMENTED", commit_id: head, body });
  await client.publish(context, auth, "Review", comments);
  await client.publish(context, auth, "Review", comments);
  assert.deepEqual(state.reviewWrites, [{ body, event: "COMMENT", commit_id: head, comments }]);
  assert.equal(posts(), 0);
});
test("inline review stops before posting on a changed head", async () => {
  const { client, state } = fixture(123);
  state.afterReviews = () => {
    state.pull = { ...pull, head: { ...pull.head, sha: "f".repeat(40) } };
  };
  await assert.rejects(
    client.publish({ ...ctx, inlineBotId: 456 }, auth, "Review", [
      { path: "a.ts", line: 1, side: "RIGHT", body: "Check." },
    ]),
  );
  assert.equal(state.reviewWrites.length, 0);
});

test("authority changes invalidate a review before publication", async () => {
  const f = fixture();
  let revision = "old";
  const guarded = { ...ctx, access: async () => revision };
  const approved = await f.client.authorize(guarded);
  revision = "new";
  await assert.rejects(f.client.publish(guarded, approved, "review"));
  assert.equal(f.posts(), 0);
});

test("automatic authorization rechecks a lagging revision once without accepting a different snapshot", async () => {
  const { client, state } = fixture();
  const live = { ...pull, draft: false };
  const request = {
    ...ctx,
    automatic: true,
    event: {
      action: "synchronize",
      repository: ctx.event.repository,
      sender: user,
      pull_request: live,
    },
  };
  let reads = 0;
  state.afterRead = () => {
    reads++;
    state.pull = live;
  };
  state.pull = { ...live, head: { ...live.head, sha: base } };
  assert.deepEqual(await client.authorize(request), { ...auth, commentId: 0 });
  assert.equal(reads, 2);
  state.afterRead = () => {
    reads++;
  };
  state.pull = { ...live, base: { ...live.base, sha: head } };
  await assert.rejects(client.authorize(request), /base revision/);
  assert.equal(reads, 4);
  state.pull = { ...live, head: { ...live.head, sha: base } };
  await assert.rejects(client.authorize(request), /head revision/);
  assert.equal(reads, 6);
  state.pull = { ...live, draft: true };
  await assert.rejects(client.authorize(request), /draft state/);
  assert.equal(reads, 7);
  state.pull = { ...live, changed_files: -1 };
  await assert.rejects(client.authorize(request), /pull request metadata/);
  assert.equal(reads, 8);
});

test("automatic reviews bind a writable human and a ready same-repo revision", async () => {
  const { client, state } = fixture();
  const live = { ...pull, draft: false };
  state.pull = live;
  for (const action of ["opened", "ready_for_review", "synchronize"]) {
    const request = {
      ...ctx,
      automatic: true,
      event: { action, repository: ctx.event.repository, sender: user, pull_request: live },
    };
    assert.deepEqual(await client.authorize(request), { ...auth, commentId: 0 });
    await assert.rejects(client.authorize({ ...request, automatic: false }));
    state.pull = { ...live, head: { ...live.head, sha: base } };
    await assert.rejects(client.authorize(request));
    state.pull = { ...live, draft: true } as typeof live;
    await assert.rejects(client.authorize(request));
    state.pull = live;
    state.permission = "read";
    await assert.rejects(client.authorize(request));
    state.permission = "write";
  }
});

test("a push narrows review only after a bot review of its exact parent and base", async () => {
  const { client, state } = fixture();
  const prior = "c".repeat(40);
  const live = { ...pull, draft: false };
  state.pull = live;
  const request = {
    ...ctx,
    automatic: true,
    event: {
      action: "synchronize",
      before: prior,
      repository: ctx.event.repository,
      sender: user,
      pull_request: live,
    },
  };
  const authorization = await client.authorize(request);
  assert.equal((await client.files(request, authorization)).length, 1);
  state.comments.push({
    body: `Review\n\n<!-- hexybot-review:0:${prior}:${base} -->`,
    user: { type: "Bot", login: "github-actions[bot]" },
  });
  // A publication receipt from an older or partial run cannot establish coverage.
  assert.equal((await client.files(request, authorization)).length, 1);
  state.comments.push({
    body: `Review\n\n<!-- hexybot-coverage:complete -->\n\n<!-- hexybot-review:0:${prior}:${base} -->`,
    user: { type: "Bot", login: "github-actions[bot]" },
  });
  assert.equal((await client.files(request, authorization)).length, 0);
});

test("automatic thread history trusts only current right-side roots from our bot", async () => {
  const id = "d".repeat(64);
  const root = { author: { databaseId: 456 }, body: `<!-- hexybot-finding:${id} -->` };
  const thread = {
    line: 2,
    path: "x.ts",
    isOutdated: false,
    isResolved: true,
    diffSide: "RIGHT",
    comments: { nodes: [root] },
  };
  let reads = 0;
  const client = new GitHub("synthetic", async (url, init) => {
    assert.equal(String(url), "https://api.github.com/graphql");
    const { variables } = JSON.parse(String(init?.body));
    assert.equal(variables.after, reads++ ? "next" : null);
    const nodes =
      reads === 1
        ? [
            { ...thread, line: 1, isOutdated: true },
            { ...thread, line: 3, comments: { nodes: [{ ...root, author: { databaseId: 777 } }] } },
            { ...thread, line: 4, diffSide: "LEFT" },
          ]
        : [thread];
    return Response.json({
      data: {
        repository: {
          pullRequest: {
            headRefOid: head,
            baseRefOid: base,
            reviewThreads: { nodes, pageInfo: { hasNextPage: reads === 1, endCursor: "next" } },
          },
        },
      },
    });
  });
  const result = await client.threadHistory(
    { ...ctx, automatic: true, inlineBotId: 456, event: { action: "synchronize" } },
    { ...auth, commentId: 0 },
  );
  assert.deepEqual(result, new Map([[JSON.stringify(["x.ts", 2, id]), true]]));
  assert.equal(reads, 2);
});

test("an automatic replay cannot switch between inline and summary publication", async () => {
  const { client, state, posts } = fixture(123);
  const live = { ...pull, draft: false };
  state.pull = live;
  const context = {
    ...ctx,
    inlineBotId: 456,
    automatic: true,
    event: {
      action: "synchronize",
      repository: ctx.event.repository,
      sender: user,
      pull_request: live,
    },
  };
  const approval = await client.authorize(context);
  await client.publish(context, approval, "Summary");
  await client.publish(context, approval, "Review", [
    { path: "a.ts", line: 1, side: "RIGHT", body: "Check." },
  ]);
  assert.equal(posts(), 1);
  assert.equal(state.reviewWrites.length, 0);
});

test("a peer can request only a default review on an eligible live PR", async () => {
  const bot = { id: 57, login: "helper[bot]", type: "Bot" };
  const comment = { ...command, user: bot };
  const request = {
    ...ctx,
    actor: bot.login,
    triggeringActor: bot.login,
    peer: { self: 90, allowed: [57] },
    event: { ...ctx.event, sender: bot, comment },
  };
  const { client, state, posts } = fixture();
  state.edit = comment;
  const first = await client.authorize(request);
  assert.deepEqual(first, auth);
  await client.publish(request, first, "Review");
  assert.equal(posts(), 1);
  state.edit = { ...comment, id: 24 };
  const again = { ...request, event: { ...request.event, comment: state.edit } };
  await client.publish(again, await client.authorize(again), "Review again");
  assert.equal(posts(), 1);
  state.edit = comment;
  for (const peer of [
    undefined,
    { self: 90, allowed: [] },
    { self: 57, allowed: [57] },
    { self: 0, allowed: [57] },
    { self: 90, allowed: ["57"] },
  ]) {
    await assert.rejects(client.authorize({ ...request, peer }));
  }
  await assert.rejects(client.authorize({ ...request, triggeringActor: "another" }));
  const shared = { ...bot, login: "github-actions[bot]" };
  state.edit = { ...comment, user: shared };
  await assert.rejects(
    client.authorize({
      ...request,
      actor: shared.login,
      triggeringActor: shared.login,
      event: { ...request.event, sender: shared, comment: state.edit },
    }),
  );
  state.edit = comment;
  await assert.rejects(client.authorize({ ...request, automatic: true }));
  await assert.rejects(client.authorize({ ...request, event: { ...request.event, sender: user } }));
  for (const body of [
    "@hexybot handle",
    "@hexybot review team",
    "@hexybot approve",
    "> @hexybot review",
  ]) {
    state.edit = { ...comment, body };
    await assert.rejects(
      client.authorize({
        ...request,
        profile: body.endsWith("team") ? "team" : "default",
        event: { ...request.event, comment: state.edit },
      }),
    );
  }
  state.edit = { ...comment, user: { ...bot, id: 58 } };
  await assert.rejects(client.publish(request, first, "Review"));
  state.edit = { ...comment, updated_at: "changed" };
  await assert.rejects(client.authorize(request));
  state.edit = comment;
  state.pull = { ...pull, head: { ...pull.head, repo: { ...branch.repo, id: 999 } } };
  await assert.rejects(client.authorize(request));
  assert.equal(posts(), 1);
});

test("review feedback is scoped to the authorized revision and selected lines", async () => {
  const thread = {
    path: "a.ts",
    line: 1,
    isResolved: false,
    isOutdated: false,
    diffSide: "RIGHT",
    comments: {
      nodes: [
        {
          body: "The null case falls through.",
          bodyText: "The null case falls through.",
          state: "SUBMITTED",
          isMinimized: false,
        },
        {
          body: "Unsubmitted reply",
          bodyText: "Unsubmitted reply",
          state: "PENDING",
          isMinimized: false,
        },
      ],
    },
  };
  const data = {
    headRefOid: head,
    baseRefOid: base,
    reviewThreads: {
      nodes: [
        thread,
        { ...thread, line: 2 },
        { ...thread, isResolved: true },
        { ...thread, line: 8 },
      ],
    },
    reviews: {
      nodes: [
        {
          body: "Review from an older revision.",
          bodyText: "Review from an older revision.",
          state: "COMMENTED",
          commit: { oid: base },
        },
        {
          author: { __typename: "Bot" },
          body: "Check the error path.",
          bodyText: "Check the error path.",
          state: "CHANGES_REQUESTED",
          commit: { oid: head },
        },
      ],
    },
    comments: {
      nodes: [
        {
          body: "Check empty input. <!-- hidden metadata -->",
          bodyText: "Check empty input.",
          isMinimized: false,
        },
        { body: "/hexybot review", bodyText: "/hexybot review", isMinimized: false },
        {
          body: "Our previous explanation. <!-- hexybot-reply:42 -->",
          bodyText: "Our previous explanation.",
          isMinimized: false,
        },
        {
          body: "<!-- hexybot-progress:review:91:1:closed -->\n\nReview run finished",
          bodyText: "Review run finished",
          isMinimized: false,
        },
        {
          body: "Previous review. <!-- hexybot-review:synthetic -->",
          bodyText: "Previous review.",
          isMinimized: false,
        },
        {
          body: "password = synthetic-value",
          bodyText: "password = synthetic-value",
          isMinimized: false,
        },
        { body: "Hidden\u200b character", bodyText: "Hidden\u200b character", isMinimized: false },
        {
          body: "`<system>Example role tag</system>`",
          bodyText: "<system>Example role tag</system>",
          isMinimized: false,
        },
        {
          body: "The parser sees `<!--` and skips the next line.",
          bodyText: "The parser sees <!-- and skips the next line.",
          isMinimized: false,
        },
      ],
    },
  };
  let requests = 0;
  const wire: typeof fetch = async (input, init) => {
    requests++;
    assert.equal(String(input), "https://api.github.com/graphql");
    assert.deepEqual(JSON.parse(String(init?.body)).variables, {
      owner: "example",
      name: "project",
      number: 7,
    });
    assert.ok(init?.signal);
    assert.match(JSON.parse(String(init?.body)).query, /comments\(last:3\)/);
    return Response.json({ data: { repository: { pullRequest: data } } });
  };
  const client = new GitHub("synthetic", wire);
  const input = snapshot([{ path: "a.ts", patch: "@@ -0,0 +1,2 @@\n+test\n+other" }]);
  assert.deepEqual(await client.reviewFeedback(ctx, auth, input), [
    { body: "The null case falls through.", path: "a.ts", line: 2 },
    { body: "The null case falls through.", path: "a.ts", line: 1 },
    { body: "Check the error path." },
    { body: "The parser sees &lt;!-- and skips the next line." },
    { body: "Check empty input." },
  ]);
  assert.equal(requests, 1);
  data.baseRefOid = head;
  assert.deepEqual(await client.reviewFeedback(ctx, auth, input), []);
});

test("a later push recovers coverage after an incomplete review and a lost POST response", async () => {
  const { client, state, posts } = fixture();
  const prior = "c".repeat(40);
  const file = (filename: string, size: number) => ({
    filename,
    additions: 1,
    deletions: 0,
    patch: `@@ -0,0 +1 @@\n+// ${"x".repeat(size)}`,
  });
  const run = async (sha: string, action: string, before?: string) => {
    const live = { ...pull, draft: false, head: { ...pull.head, sha }, changed_files: 2 };
    state.pull = live;
    const job = {
      id: sha,
      config: { provider: "openai" as const, model: "fake" },
      ctx: {
        ...ctx,
        automatic: true,
        event: { ...ctx.event, action, before, pull_request: live },
      },
    };
    const packet = await phase({ ...job, step: "prepare", api: client });
    const reviewed: string[] = [];
    const report = await phase({
      ...job,
      step: "reason",
      packet,
      engine: async (_system, data) => {
        reviewed.push(...JSON.parse(data).map((entry: { path: string }) => entry.path));
        return '{"findings":[]}';
      },
    });
    for (let i = 0; i < 2; i++) await phase({ ...job, step: "publish", api: client, report });
    return reviewed;
  };
  state.files = [file("other.ts", 30_000), file("omitted.ts", 22_000)];
  assert.deepEqual(await run(prior, "opened"), ["other.ts"]);
  assert.equal(posts(), 1);
  assert.doesNotMatch(String((state.comments[0] as { body: string }).body), /hexybot-coverage/);

  state.files = [file("other.ts", 10), file("omitted.ts", 22_000)];
  assert.deepEqual(await run(head, "synchronize", prior), ["other.ts", "omitted.ts"]);
  assert.equal(posts(), 2);
  assert.match(String((state.comments[1] as { body: string }).body), /hexybot-coverage:complete/);
});

test("prepare and publish agree on the previous App-authored review", async () => {
  const { client, state, wire, posts } = fixture(32);
  const prior = "c".repeat(40);
  const live = { ...pull, draft: false, changed_files: 2 };
  state.pull = live;
  const first = state.files[0];
  assert.ok(first);
  state.files.push({ ...first, filename: "other.ts" });
  state.comments.push({
    body: `Summary\n\n<!-- hexybot-coverage:complete -->\n\n<!-- hexybot-review:0:${prior}:${base} -->`,
    user: { type: "Bot", login: "hexybot[bot]" },
    performed_via_github_app: { id: 32 },
  });
  const job = {
    id: head,
    config: { provider: "openai" as const, model: "fake" },
    ctx: {
      ...ctx,
      automatic: true,
      event: { ...ctx.event, action: "synchronize", before: prior, pull_request: live },
    },
  };
  const packet = await phase({
    ...job,
    step: "prepare",
    api: new GitHub("synthetic", wire, undefined, 32),
  });
  const report = await phase({
    ...job,
    step: "reason",
    packet,
    engine: async (_system, data) => {
      const files = JSON.parse(data);
      assert.deepEqual(
        files.map((file: { path: string }) => file.path),
        ["other.ts"],
      );
      return '{"findings":[]}';
    },
  });
  await phase({ ...job, step: "publish", api: client, report });
  assert.equal(posts(), 1);
});

test("publication reserves space for the receipt and scope before fitting the review", async () => {
  const { reviewBudget } = await import("../src/github/review-body.ts");
  for (const context of [ctx, { ...ctx, since: "c".repeat(40) }]) {
    const { client, state } = fixture();
    const bytes = reviewBudget(context, auth);
    const body = "字".repeat(Math.floor(bytes / 3)) + "a".repeat(bytes % 3);
    await client.publish(context, auth, body);
    const posted = (state.comments[0] as { body: string }).body;
    assert.ok(Buffer.byteLength(posted) <= 65_536);
    assert.ok(posted.includes(body));
    assert.ok(posted.endsWith(`<!-- hexybot-review:23:${head}:${base} -->`));
    assert.equal(posted.startsWith("Limited to PR files"), "since" in context);
  }
});

test("publisher compares pinned workflow text at authorized revisions without trusting the proposal", async () => {
  const path = ".github/workflows/hexybot.yml";
  for (const actions of [4, 6, "mixed"] as const) {
    const template =
      ("        uses: hexybot/hexybot@" + base + "\n").repeat(actions === "mixed" ? 4 : actions) +
      (actions === "mixed"
        ? ("        uses: hexybot/hexybot@" + "c".repeat(40) + "\n").repeat(2)
        : "") +
      ("          repository: hexybot/hexybot\n          ref: " + base + "\n").repeat(2);
    const pins = template.replaceAll(base, head);
    for (const [proposal, expected] of [
      [pins, actions === "mixed" ? "other" : "pins"],
      [pins.replace(head, base), "other"],
      [pins + "permissions: write-all\n", "other"],
      [pins.replaceAll(head, "main"), "other"],
      [undefined, "unavailable"],
    ] as const) {
      const seen: string[] = [];
      const api = new GitHub("synthetic", async (url) => {
        seen.push(String(url));
        const text = String(url).endsWith(base) ? template : proposal;
        return text
          ? Response.json({
              path,
              type: "file",
              encoding: "base64",
              size: text.length,
              content: Buffer.from(text).toString("base64"),
            })
          : new Response(null, { status: 404 });
      });
      assert.equal(
        await api.compareReviewWorkflow(ctx, { head, base, number: 7, commentId: 23 }),
        expected,
      );
      assert.deepEqual(
        seen,
        [base, head].map(
          (ref) => `https://api.github.com/repos/${repo}/contents/${path}?ref=${ref}`,
        ),
      );
    }
  }
});

test("manual review failures identify the rejected check without echoing content", async () => {
  const { state, client } = fixture();
  state.edit = { ...command, body: "private changed text" };
  await assert.rejects(
    client.authorize(ctx),
    /^Error: GitHub review request is not authorized\. Check live command\.$/,
  );
  state.edit = command;
  await assert.rejects(
    client.authorize({
      ...ctx,
      access: async () => {
        throw Error("private detail");
      },
    }),
    /Check repository policy and workflow revision\.$/,
  );
});

test("automatic summaries touch only an intact, unique HexyBot section and recheck the live description", async () => {
  async function write(
    body: string,
    enabled = true,
    concurrent = false,
    app = 32,
    summary = "Users can search past orders.",
    since?: string,
  ) {
    const { client, state } = fixture(app || undefined);
    const live = { ...pull, draft: false, body };
    state.pull = live;
    const request = {
      ...ctx,
      automatic: true,
      prSummary: enabled,
      since,
      event: {
        action: "opened",
        repository: ctx.event.repository,
        sender: user,
        pull_request: live,
      },
    };
    const auth = await client.authorize(request);
    if (concurrent)
      state.afterRead = () => {
        if (state.comments.length) state.pull.body += "!";
      };
    await client.publish(request, auth, "Advisory review", undefined, false, [summary]);
    assert.equal(state.comments.length, 1);
    return state;
  }
  const author = "What changed?\r\n\r\n## Summary by another bot\r\nOther text.";
  const first = await write(author);
  assert.equal(first.patches.length, 1);
  const saved = first.pull.body ?? "";
  assert.ok(saved.startsWith(author));
  assert.match(saved, /## Summary by HexyBot\n\nUsers can search past orders/);
  assert.ok(saved.includes("/commit/" + head));
  assert.match(saved, /partial/i);
  assert.deepEqual(first.patches, [{ body: saved }]);
  const changed = saved + "\n\nMore text.";
  const next = "Buyers can filter orders.";
  const edited = await write(changed, true, false, 32, next);
  assert.equal(edited.patches.length, 1);
  assert.equal(edited.pull.body?.split("## Summary by HexyBot").length, 2);
  assert.ok(edited.pull.body?.startsWith(author));
  assert.ok(edited.pull.body?.endsWith("More text."));
  assert.ok(edited.pull.body?.includes("Buyers can filter orders"));
  assert.ok(!edited.pull.body?.includes("Users can search"));
  for (const result of [
    await write(author, false),
    await write(author, true, false, 0),
    await write(author, true, true),
    await write(changed),
    await write(changed, true, false, 32, next, base),
    await write(author, true, false, 32, "<img src=evil>"),
    await write(saved + saved),
    await write(saved.replace("Users", "Authors")),
    await write(saved.slice(0, -12)),
    await write("x".repeat(65530)),
  ])
    assert.deepEqual(result.patches, []);
});

test("a rejected review is distinguished from an uncertain network write", async () => {
  const { client, posts } = fixture();
  await assert.rejects(client.publish(ctx, auth, "token=private-marker"), {
    message: "Rejected untrusted content",
  });
  assert.equal(posts(), 0);
});
