import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { policy } from "../src/automation/policy.ts";
import { Queue } from "../src/automation/queue.ts";
import { concepts } from "../src/concepts.ts";
import { digest } from "../src/core.ts";
import { selectContext } from "../src/drafts/context.ts";
import { gitHash } from "../src/drafts/tree.ts";

const sha = "a".repeat(40);
const config = {
  repo: "org/source",
  repoId: 1,
  installation: 4,
  owners: [3],
  mode: "triage",
  maxCalls: 2,
  enabled: true,
  contextPaths: ["src/"],
};
test("code search maps vocabulary onto camel case identifiers", () => {
  const path = "src/a.ts",
    bytes = Buffer.from("function authenticateUser() {}");
  assert.equal(
    selectContext(
      new Map([[path, { path, bytes, sha, mode: "100644" }]]),
      ["src/"],
      new Set(),
      "login",
    )[0]?.path,
    path,
  );
});
test("knowledge reads pinned public dependencies and bounded commit subjects, then purges derived terms", async (t) => {
  const { knowledge } = await import("../src/automation/knowledge.ts");
  const dir = mkdtempSync(join(tmpdir(), "knowledge-"));
  const reference = { repo: "org/library", repoId: 2, sha, paths: ["src/"] };
  const p = policy({ ...config, knowledge: { history: true, references: [reference] } });
  const q = new Queue(join(dir, "test.db"), p, "s".repeat(40));
  t.after(() => {
    q.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const bytes = Buffer.from("function authenticateUser() {}"),
    blob = gitHash("blob", bytes);
  let hidden = false;
  const request: typeof fetch = async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/library"))
      return Response.json({
        id: 2,
        full_name: "org/library",
        private: hidden,
        visibility: hidden ? "private" : "public",
      });
    if (path.endsWith("/commits"))
      return Response.json([{ sha, commit: { message: "Improve signin\nthis stays private" } }]);
    if (path.endsWith(`/trees/${sha}`))
      return Response.json({
        truncated: false,
        tree: [{ path: "src/a.ts", sha: blob, mode: "100644", type: "blob", size: bytes.length }],
      });
    if (path.endsWith(`/blobs/${blob}`))
      return Response.json({ encoding: "base64", sha: blob, content: bytes.toString("base64") });
    throw Error(path);
  };
  const run = () =>
    knowledge(q, "synthetic", request, sha, ["src/b.ts"], "login", {
      HEXYBOT_READ_2: "fixture-token",
    });
  const result = JSON.stringify(await run());
  assert.match(result, /authenticateUser/);
  assert.match(result, /Improve signin/);
  assert.doesNotMatch(result, /stays private/);
  assert.equal(q.db.prepare("select count(*) n from concepts").get()?.n, 1);
  hidden = true;
  await assert.rejects(run);
  q.stop();
  q.purge();
  assert.equal(q.db.prepare("select count(*) n from concepts").get()?.n, 0);
});

test("knowledge finds a related implementation from shared concepts without a query substring", () => {
  const sources = [
    "receipt settleBalance transactionLedger",
    "settleBalance transactionLedger credit",
    "main unrelated",
    "other topic",
  ];
  const entries = sources.map((body, i) => {
    const path = `src/f${i}.ts`;
    return [path, { path, bytes: Buffer.from(body), sha, mode: "100644" }] as const;
  });
  const files = new Map(entries);
  const results = selectContext(files, ["src/"], new Set(), "receipt", (_sha, text) =>
    concepts(text).map(digest),
  );
  assert.deepEqual(
    results.map((r) => r.path),
    ["src/f0.ts", "src/f1.ts"],
  );
});
test("draft retrieval is an explicit knowledge opt-in", async () => {
  const { knowledgeConfig } = await import("../src/automation/knowledge.ts");
  assert.equal(knowledgeConfig({ drafts: true, history: true }).drafts, true);
  assert.throws(() => knowledgeConfig({ drafts: "always" }));
});

test("private references require a per-destination grant and matching private owners", async (t) => {
  const { knowledge } = await import("../src/automation/knowledge.ts");
  const ref = { repo: "org/library", repoId: 2, sha, paths: ["src/"], ownerId: 9 };
  const p = policy({ ...config, knowledge: { references: [ref] } });
  const dir = mkdtempSync(join(tmpdir(), "private-ref-"));
  const q = new Queue(join(dir, "test.db"), p, "s".repeat(40));
  t.after(() => {
    q.close();
    rmSync(dir, { force: true, recursive: true });
  });
  let owner = 9,
    visible = false;
  const request: typeof fetch = async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/source"))
      return Response.json({
        id: 1,
        full_name: "org/source",
        private: !visible,
        visibility: visible ? "public" : "private",
        owner: { id: owner },
      });
    if (path.endsWith("/library"))
      return Response.json({
        id: 2,
        full_name: "org/library",
        private: true,
        visibility: "private",
        owner: { id: 9 },
      });
    if (path.endsWith(`/trees/${sha}`)) return Response.json({ truncated: false, tree: [] });
    throw Error(path);
  };
  const run = (env: NodeJS.ProcessEnv) =>
    knowledge(q, "read-token", request, sha, [], "login", env);
  const env = { HEXYBOT_PRIVATE_READ_4_1_2: "scope-token" };
  await assert.rejects(run({ HEXYBOT_READ_2: "general-token" }));
  assert.equal((await run(env))?.references[0]?.repo, ref.repo);
  owner = 8;
  await assert.rejects(run(env));
  owner = 9;
  visible = true;
  await assert.rejects(run(env));
});
