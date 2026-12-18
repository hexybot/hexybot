import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { resume } from "../src/drafts/recovery.ts";

test("encrypted checkpoints bind repository, approved task, run and attempt", () => {
  const secret = randomBytes(32).toString("hex");
  const scope = { repoId: 7, run: "123", approval: "a".repeat(64) };
  let file = Buffer.alloc(0) as Buffer;
  const first = resume(secret, scope, 1, undefined, (data) => {
    file = data;
  });
  const id = "b".repeat(64);
  first.steps.save(1, id, "private notes");
  first.checkpoint.save("private patch", id);
  assert.doesNotMatch(file.toString(), /private/);
  const saved = Buffer.from(file);
  const next = resume(secret, scope, 2, saved, (data) => {
    file = data;
  });
  assert.equal(next.steps.read(1, id), "private notes");
  assert.equal(next.steps.read(1, "c".repeat(64)), undefined);
  assert.equal(next.checkpoint.restore(id), "private patch");
  assert.throws(() => next.checkpoint.restore("other"));
  for (const change of [{ run: "124" }, { repoId: 9 }, { approval: "d".repeat(64) }])
    assert.throws(() => resume(secret, { ...scope, ...change }, 2, saved, () => {}));
  assert.throws(() => resume(secret, scope, 3, saved, () => {}));
  assert.throws(() => resume(secret, scope, 2, undefined, () => {}));
  assert.throws(() => resume("bad", scope, 1, undefined, () => {}));
  saved[0] = 255 - (saved[0] ?? 0);
  assert.throws(() => resume(secret, scope, 2, saved, () => {}));
  next.checkpoint.publishing();
  const third = resume(secret, scope, 3, file, () => {});
  assert.equal(third.checkpoint.restore(id), "private patch");
  assert.throws(() => third.checkpoint.save("different", id));
});
