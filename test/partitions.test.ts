import assert from "node:assert/strict";
import test from "node:test";
import { policy } from "../src/automation/policy.ts";
import { partitionEngine } from "../src/partitions.ts";

const groups = [["a.ts"], ["b.ts"]];
const files = groups
  .flat()
  .map((path, i) => ({ path, before: String(i).repeat(40), content: "original" }));
const input = JSON.stringify({ goal: "change both", files });
test("approval pins an exact disjoint partition and rejects automatic workers", () => {
  const raw = {
    repo: "org/repo",
    repoId: 1,
    installation: 2,
    owners: [1],
    mode: "approval",
    enabled: true,
    maxCalls: 4,
    draftWorkers: ["edge"],
    profiles: { edge: { provider: "command-code", model: "fixture", secret: "HEXYBOT_MODEL_KEY" } },
    paths: groups.flat(),
    image: "node@sha256:" + "a".repeat(64),
    check: ["node", "--test"],
  };
  const repair = { ...raw, draftWorkers: undefined, repairProfile: "edge", revisions: 1 };
  assert.equal(policy(repair).repairProfile?.profile, "edge");
  assert.throws(() => policy({ ...repair, revisions: 0 }));
  assert.throws(() => policy({ ...repair, repairProfile: "default" }));
  const p = policy({ ...raw, draftPartitions: groups });
  assert.notEqual(p.revision, policy(raw).revision);
  for (const bad of [[["a.ts"], ["a.ts"]], [["a.ts"], ["c.ts"]], groups.slice(1)])
    assert.throws(() => policy({ ...raw, draftPartitions: bad }));
  assert.throws(() => policy({ ...raw, mode: "automatic", draftPartitions: groups }));
});
test("isolated edits reject stale and foreign files, checkpoint only validated work and resume", async () => {
  const saved = new Map<string, string>();
  const counts = [0, 0];
  let invalid = true;
  const engine = partitionEngine(
    groups,
    groups.map((paths, i) => async (_, data) => {
      counts[i] = (counts[i] ?? 0) + 1;
      assert.deepEqual(
        JSON.parse(data).files.map((f: { path: string }) => f.path),
        paths,
      );
      return JSON.stringify({
        edits: [
          { path: paths[0], before: i && invalid ? "stale" : files[i]?.before, content: "new" },
        ],
      });
    }),
    {
      read: (_, key) => saved.get(key),
      save: (_, key, v) => {
        saved.set(key, v);
      },
    },
  );
  await assert.rejects(engine("draft", input, AbortSignal.timeout(1000)));
  invalid = false;
  const result = await engine("draft", input, AbortSignal.timeout(1000));
  assert.deepEqual(
    JSON.parse(result).edits.map((e: { path: string }) => e.path),
    groups.flat(),
  );
  assert.deepEqual(counts, [1, 2]);
  await assert.rejects(
    engine("draft", JSON.stringify({ files: files.slice(1) }), AbortSignal.timeout(1000)),
  );
  const foreign = partitionEngine(
    groups,
    groups.map(() => async () => JSON.stringify({ edits: [files[0]] })),
  );
  await assert.rejects(foreign("draft", input, AbortSignal.timeout(1000)));
});

test("invalid replacement text never poisons the worker checkpoint", async () => {
  for (const content of ["   ", "\0", "\ud800"]) {
    const saved: number[] = [];
    const engine = partitionEngine(
      groups,
      files.map(
        ({ path, before }) =>
          async () =>
            JSON.stringify({ edits: [{ path, before, content }] }),
      ),
      { read: () => undefined, save: (i) => saved.push(i) },
    );
    await assert.rejects(engine("draft", input, AbortSignal.timeout(500)));
    assert.deepEqual(saved, []);
  }
});
