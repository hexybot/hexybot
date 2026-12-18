import assert from "node:assert/strict";
import test from "node:test";
import { gitHash, loadTree, readFiles, treeHash } from "../src/drafts/tree.ts";

test("sparse drafts retain excluded tree hashes without fetching protected or oversized blobs", async () => {
  const visible = Buffer.from("safe");
  const blob = {
    mode: "100644",
    type: "blob",
    path: "lib.ts",
    size: 4,
    sha: gitHash("blob", visible),
  };
  const hidden = { ...blob, path: "credentials.ts", size: 50000000, sha: "a".repeat(40) };
  const tree = [blob, hidden];
  const sha = treeHash(tree.map((f) => ({ ...f, bytes: Buffer.alloc(0) })));
  const get = async (path: string) => {
    if (path.includes("trees")) return { sha, tree, truncated: false };
    assert.equal(path, `/git/blobs/${blob.sha}`);
    return { sha: blob.sha, content: visible.toString("base64"), encoding: "base64" };
  };
  await assert.rejects(loadTree(get, sha));
  const files = await loadTree(get, sha, ["lib.ts"]);
  await readFiles(get, files);
  assert.equal(files.get("credentials.ts")?.bytes.length, 0);
  assert.equal(treeHash(files.values()), sha);
  await assert.rejects(loadTree(get, sha, ["credentials.ts"]));
  await assert.rejects(loadTree(get, sha, ["absent"]));
});
