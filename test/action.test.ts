import assert from "node:assert/strict";
import { test } from "node:test";
import { phase } from "../src/phases.ts";

const auth = { number: 4, commentId: 52, head: "a".repeat(40), base: "b".repeat(40) };
const ctx = { repo: "test/project", event: {}, actor: "trusted", triggeringActor: "trusted" };
const raw = [{ path: "file", patch: "@@ -0,0 +1 @@\n+new" }];
const config = { provider: "command-code" as const, model: "mock" };
const run = { id: "1", ctx, config };
const api = { authorize: async () => auth, files: async () => raw, publish: async () => {} };
test("phase boundaries bind data to the run, route, snapshot and validated lines", async () => {
  const packet = await phase({ ...run, step: "prepare", api });
  const engine = async () => JSON.stringify({ findings: [] });
  const report = await phase({ ...run, step: "reason", engine, packet });
  let posted = "";
  const publisher = {
    ...api,
    publish: async (_ctx: unknown, _auth: unknown, body: string) => {
      posted = body;
    },
  };
  const publication = { ...run, step: "publish" as const, report, api: publisher };
  await assert.rejects(phase({ ...publication, id: "other" }));
  await assert.rejects(phase({ ...publication, api: { ...publisher, files: async () => [] } }));
  await assert.rejects(phase({ ...publication, report: "invalid" }));
  await assert.rejects(phase({ ...run, step: "reason", engine, packet, id: "2" }));
  await assert.rejects(
    phase({ ...run, step: "reason", engine, packet, config: { ...config, model: "different" } }),
  );
  assert.equal(posted, "");
  await phase(publication);
  assert.match(posted, /advisory review/i);
});
test("empty snapshots skip billing and report omissions", async () => {
  const noFiles = {
    ...api,
    files: async () => [{ path: ".env", patch: "@@ -0,0 +1 @@\n+secret" }],
  };
  const packet = await phase({ ...run, step: "prepare", api: noFiles });
  assert.doesNotMatch(Buffer.from(packet, "base64").toString(), /secret|\.env/);
  const report = await phase({
    ...run,
    step: "reason",
    packet,
    engine: async () => {
      throw Error("never call");
    },
  });
  let posted = "";
  await phase({
    ...run,
    step: "publish",
    report,
    api: {
      ...noFiles,
      publish: async (_c, _a, body) => {
        posted = body;
      },
    },
  });
  assert.match(posted, /incomplete/i);
});

test("handle recommends closing an incompatible Node typings update without inference", async () => {
  const handle = { ...run, ctx: { ...ctx, handle: true } };
  let posted = "";
  const client = {
    ...api,
    nodeMajor: async () => 24,
    files: async () => [
      {
        path: "package.json",
        patch: '@@ -3 +3 @@\n-  "@types/node": "24.19.5",\n+  "@types/node": "26.6.12",',
      },
    ],
    publish: async (_ctx: unknown, _auth: unknown, body: string) => {
      posted = body;
    },
  };
  const packet = await phase({ ...handle, step: "prepare", api: client });
  const report = await phase({
    ...handle,
    step: "reason",
    packet,
    engine: async () => assert.fail("deterministic check should not bill"),
  });
  await phase({ ...handle, step: "publish", report, api: client });
  assert.match(posted, /Close or revise/);
  assert.match(posted, /package\\\.json:3/);
});
