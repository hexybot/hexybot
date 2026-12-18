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

import { council } from "../src/council.ts";
import { catalog } from "../src/profiles.ts";

test("council binds independent briefs and validates all votes before one publication", async () => {
  const profiles = catalog(config, {
    deep: { ...config, model: "second", secret: "HEXYBOT_MODEL_KEY_DEEP" },
  });
  for (const policy of [
    [],
    ["default"],
    ["default", "default"],
    ["default", "missing"],
    ["default", "deep", "deep", "deep"],
  ])
    assert.throws(() => council(profiles, policy));
  const members = council(profiles, ["default", "deep"]);
  const work = { ...run, members };
  const packet = await phase({ ...work, step: "prepare", api });
  const calls: string[] = [];
  const finding = {
    path: "file",
    line: 1,
    title: "Missing guard",
    severity: "low",
    evidence: "Input throws",
    suggestion: "Reject invalid inputs",
  };
  const reason = {
    ...work,
    step: "reason" as const,
    engine: async () => assert.fail(),
    packet,
    worker: (member: (typeof members)[number]) => async (system: string, data: string) => {
      calls.push(system);
      assert.ok(data.includes("new"));
      return JSON.stringify({
        findings: [{ ...finding, severity: member.profile === "deep" ? "high" : "low" }],
      });
    },
  };
  const report = await phase(reason);
  assert.equal(new Set(calls).size, 2);
  await assert.rejects(phase({ ...reason, members: [...members].reverse() }));
  let posted = "";
  const publish = {
    ...work,
    step: "publish" as const,
    report,
    api: {
      ...api,
      publish: async (_ctx: unknown, _auth: unknown, text: string) => {
        posted = text;
      },
    },
  };
  const bad = JSON.parse(Buffer.from(report, "base64").toString());
  bad.votes[1][0].line = 7;
  await assert.rejects(
    phase({ ...publish, report: Buffer.from(JSON.stringify(bad)).toString("base64") }),
  );
  assert.equal(posted, "");
  await phase(publish);
  assert.equal(posted.match(/Missing guard/g)?.length, 1);
  assert.match(posted, /default.*low.*deep.*high/);
  assert.match(posted, /second/);
  await assert.rejects(phase({ ...reason, worker: () => async () => "invalid" }));
});

test("caller hints reach the reviewer without adding finding anchors or git data", async () => {
  const callers = [
    { path: "file", symbol: "load", caller: "testLoad", callerPath: "test.ts", line: 2 },
  ];
  const packet = await phase({ ...run, step: "prepare", api, context: async () => callers });
  const engine = async (system: string, data: string) => {
    assert.match(system, /caller/i);
    assert.deepEqual(JSON.parse(data).callers, callers);
    return JSON.stringify({ findings: [] });
  };
  const report = await phase({ ...run, step: "reason", packet, engine });
  assert.doesNotMatch(Buffer.from(report, "base64").toString(), /testLoad/);
  await phase({ ...run, step: "publish", api, report });
  await assert.rejects(
    phase({
      ...run,
      step: "reason",
      packet,
      engine: async () =>
        JSON.stringify({
          findings: [
            {
              path: "test.ts",
              line: 2,
              title: "Error",
              severity: "low",
              evidence: "testLoad",
              suggestion: "Check",
            },
          ],
        }),
    }),
  );
  const fallback = await phase({
    ...run,
    step: "prepare",
    api,
    context: async () => {
      throw Error();
    },
  });
  assert.equal(fallback, await phase({ ...run, step: "prepare", api }));
});
