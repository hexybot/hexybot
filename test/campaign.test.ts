import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { campaign, planFor } from "../src/automation/campaign.ts";
import { gitHash, treeHash } from "../src/drafts/tree.ts";

const image = `node@sha256:${"a".repeat(64)}`;
const member = (id: number) => ({
  repo: `org/app${id}`,
  id,
  base: "b".repeat(40),
  goal: "Update contracts",
  image,
  check: ["test"],
  groups: [["main.ts"]],
});
const config = {
  owner: 3,
  installation: 4,
  actor: "owner",
  actorId: 7,
  maxCalls: 10,
  goal: "Coordinate contract change",
  integration: { image, check: ["combined"] },
  repositories: [member(1), { ...member(2), imports: [{ id: 1, paths: ["main.ts"] }] }],
};
test("campaign validates the full graph before starting", () => {
  const first = member(1);
  assert.throws(() => planFor({ ...config, repositories: [first, first] }));
  assert.throws(() => planFor({ ...config, repositories: config.repositories.toReversed() }));
  assert.throws(() => planFor({ ...config, repositories: [{ ...first, kind: "security" }] }));
  assert.throws(() =>
    planFor({
      ...config,
      repositories: [{ ...first, groups: [[".github/workflows/release.yml"]] }],
    }),
  );
  const groups = Array.from({ length: 45 }, (_, i) => [`src/file${i}.ts`]);
  assert.equal(
    planFor({ ...config, maxCalls: 50, repositories: [{ ...first, groups }] }).repositories[0]
      ?.groups.length,
    45,
  );
});
test("a late integration failure prevents all publication and revocation prevents release", async () => {
  const log: string[] = [];
  let revoked = false,
    fail = true;
  const data = Buffer.from("test");
  const file = { path: "main.ts", bytes: data, sha: gitHash("blob", data), mode: "100644" };
  const tree = treeHash([file]);
  const plan = planFor(config);
  const run = () =>
    campaign(
      plan,
      {
        authorize: async (item) => {
          if (revoked && item.id === 2) throw Error("revoked");
        },
        stage: async (item, imports) => {
          log.push(`stage${item.id}`);
          if (item.id === 2) assert.match(JSON.stringify(imports), /test/);
          return {
            tree,
            files: new Map([[file.path, file]]),
            publish: async () => {
              log.push(`publish${item.id}`);
              return { tree, url: "fixture" };
            },
          };
        },
        verify: async (root) => {
          for (const id of [1, 2])
            assert.equal(await readFile(join(root, String(id), "main.ts"), "utf8"), "test");
          log.push("integration");
          if (fail) throw Error("broken");
          revoked = true;
        },
      },
      true,
    );
  await assert.rejects(run, /broken/);
  fail = false;
  await assert.rejects(run, /revoked/);
  assert.deepEqual(log, ["stage1", "stage2", "integration", "stage1", "stage2", "integration"]);
});
test("two real draft pipelines verify a scanner repair and imported change without writes", async () => {
  const { runCampaign } = await import("../src/automation/campaign.ts");
  const { digest } = await import("../src/core.ts");
  const { RegressionObserved } = await import("../src/drafts/sandbox.ts");
  const targets = ["main.ts", ...Array.from({ length: 44 }, (_, i) => `part-${i}.ts`)];
  const raw = {
    ...config,
    repositories: [
      {
        ...member(1),
        kind: "security",
        probe: ["scan"],
        groups: [targets.slice(0, 20), targets.slice(20, 40), targets.slice(40)],
      },
      config.repositories[1],
    ],
  };
  const approval = () => `verify:${digest(raw)}`;
  const bytes = Buffer.from("before");
  const file = { path: "main.ts", bytes, sha: gitHash("blob", bytes), mode: "100644" };
  const files = targets.map((path) => ({ ...file, path }));
  const tree = treeHash(files);
  const request: typeof fetch = async (url, init) => {
    assert.equal(init?.method, "GET");
    const pathname = new URL(String(url)).pathname;
    const id = Number(pathname.split("/")[3]?.at(-1));
    const path = pathname.replace(`/repos/org/app${id}`, "");
    if (!path)
      return Response.json({
        id,
        owner: { id: 3 },
        full_name: `org/app${id}`,
        private: true,
        visibility: "private",
        default_branch: "main",
        archived: false,
        disabled: false,
      });
    if (path.startsWith("/collaborators"))
      return Response.json({ user: { id: 7, type: "User" }, permission: "write" });
    if (path === "/commits/main") return Response.json({ sha: member(id).base });
    if (path === "/git/ref/heads/main")
      return Response.json({
        ref: "refs/heads/main",
        object: { type: "commit", sha: member(id).base },
      });
    if (path.startsWith("/git/ref/heads/hexybot")) return Response.json({}, { status: 404 });
    if (path.startsWith("/git/commits"))
      return Response.json({ sha: member(id).base, tree: { sha: tree } });
    if (path.startsWith("/git/trees"))
      return Response.json({
        sha: tree,
        truncated: false,
        tree: files.map((f) => ({
          type: "blob",
          path: f.path,
          size: bytes.length,
          sha: f.sha,
          mode: f.mode,
        })),
      });
    if (path.startsWith("/git/blobs"))
      return Response.json({
        sha: file.sha,
        encoding: "base64",
        content: bytes.toString("base64"),
      });
    throw Error(path);
  };
  const calls: string[] = [];
  const result = await runCampaign(
    raw,
    (id) => ({
      read: `read-${id}`,
      engine: async (_system, data) => {
        if (id === 2) assert.match(data, /corrected-1/);
        return JSON.stringify({
          edits: JSON.parse(data).files.map(
            ({ path, before }: { path: string; before: string }) => ({
              path,
              before,
              content: `corrected-${id}`,
            }),
          ),
        });
      },
    }),
    approval,
    request,
    async (root, _image, cmd) => {
      calls.push(cmd.join(""));
      if (cmd[0] === "combined")
        for (const path of targets)
          assert.equal(await readFile(join(root, "1", path), "utf8"), "corrected-1");
      if (cmd[0] === "scan" && (await readFile(join(root, "main.ts"), "utf8")) === "before")
        throw new RegressionObserved();
    },
  );
  assert.equal(result.length, 2);
  assert.deepEqual(calls, ["scan", "test", "test", "scan", "test", "test", "combined"]);
});

test("release replays authenticated edits without inference and refuses changed inputs", async (t) => {
  const { cachedEngine } = await import("../src/automation/campaign-cache.ts");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const root = await mkdtemp(join(tmpdir(), "campaign-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const signal = AbortSignal.timeout(1000);
  let count = 0;
  const run = (release: boolean, key = "f".repeat(64), data = "input") =>
    cachedEngine(root, key, "a".repeat(64), 1, release, async () => {
      count++;
      return "private edit";
    })("task", data, signal);
  assert.equal(await run(false), "private edit");
  assert.equal(await run(true), "private edit");
  await assert.rejects(run(true, "d".repeat(64)));
  await assert.rejects(run(true, undefined, "new"));
  assert.equal(count, 1);
});
test("release binds every verified tree before the first draft can be sent", async () => {
  const { digest } = await import("../src/core.ts");
  const plan = planFor({ ...config, visibility: "public" });
  const file = {
    path: "main.ts",
    bytes: Buffer.from("v"),
    mode: "100644",
    sha: gitHash("blob", Buffer.from("v")),
  };
  const tree = treeHash([file]);
  const sent: number[] = [];
  const run = (receipt: string) =>
    campaign(
      plan,
      {
        authorize: async () => {},
        stage: async (item) => ({
          tree,
          files: new Map([[file.path, file]]),
          publish: async () => {
            sent.push(item.id);
            return { tree, url: "fixture" };
          },
        }),
        verify: async () => {},
      },
      true,
      AbortSignal.timeout(5000),
      receipt,
    );
  await assert.rejects(run("a".repeat(64)));
  assert.deepEqual(sent, []);
  await run(digest(plan.repositories.map((item) => ({ repo: item.repo, tree }))));
  assert.deepEqual(sent, [1, 2]);
  assert.throws(() =>
    planFor({
      ...config,
      visibility: "public",
      repositories: [{ ...member(1), kind: "security", probe: ["test"] }],
    }),
  );
});

test("staged integration checks every rollout prefix and reverse rollback before publishing", async () => {
  const { digest } = await import("../src/core.ts");
  const staged = { forward: ["advance"], rollback: ["rollback"] };
  const plan = planFor({ ...config, integration: { ...config.integration, staged } });
  const snapshot = (value: string) => {
    const bytes = Buffer.from(value);
    return new Map([
      ["main.ts", { path: "main.ts", mode: "100644", sha: gitHash("blob", bytes), bytes }],
    ]);
  };
  const tests: string[] = [],
    sent: number[] = [];
  let fail = true;
  const run = () =>
    campaign(
      plan,
      {
        authorize: async () => {},
        stage: async (item) => {
          const files = snapshot("new");
          const tree = treeHash(files.values());
          return {
            files,
            tree,
            baseline: snapshot("old"),
            publish: async () => {
              sent.push(item.id);
              return { tree, url: "fixture" };
            },
          };
        },
        verify: async (root, _image, command) => {
          const pair = await Promise.all(
            [1, 2].map((id) => readFile(join(root, String(id), "main.ts"), "utf8")),
          );
          tests.push([command[0], ...pair].join("/"));
          if (fail && command[0] === "rollback") throw Error("rollback blocked");
        },
      },
      true,
      AbortSignal.timeout(5000),
      digest(
        plan.repositories.map((item) => ({
          repo: item.repo,
          tree: treeHash(snapshot("new").values()),
        })),
      ),
    );
  await assert.rejects(run, /rollback blocked/);
  assert.deepEqual(sent, []);
  fail = false;
  tests.length = 0;
  await run();
  assert.deepEqual(tests, [
    "advance/new/old",
    "combined/new/new",
    "rollback/new/old",
    "rollback/old/old",
  ]);
  assert.deepEqual(sent, [1, 2]);
  assert.throws(() =>
    planFor({
      ...config,
      integration: { ...config.integration, staged: { forward: ["attempt"] } },
    }),
  );
});
