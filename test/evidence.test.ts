import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshot } from "../src/core.ts";
import { summarize } from "../src/council.ts";
import { phase } from "../src/phases.ts";
import { review } from "../src/review.ts";
import { setup, teamEngine } from "../src/teams.ts";

const files = [
  {
    path: "cost.js",
    patch: "@@ -1 +1 @@\n-return units * price\n+return (units || 1) * Math.floor(price)",
  },
];
const input = snapshot(files);
const a = {
  path: "cost.js",
  line: 1,
  title: "Fix total",
  severity: "medium",
  evidence: "Zero units now cost one unit",
  suggestion: "Keep zero",
};
const b = { ...a, evidence: "Two units at 1.5 cost 2 instead of 3", suggestion: "Keep decimals" };
const config = { provider: "openai" as const, model: "fake" };
const members = ["alpha", "beta"].map((profile) => ({ ...config, profile, secret: "unused" }));
test("council keeps different failures under a shared title and combines matching explanations", () => {
  const body = summarize(input, members, [[a], [b]]);
  assert.match(body, /Zero units/);
  assert.match(body, /Keep decimals/);
  assert.doesNotMatch(
    summarize(input, members, [[a], [{ ...a, title: "Another title" }]]),
    /2 findings/,
  );
});
test("reviewers look for counterevidence and preserve existing contracts", async () => {
  const prompts: string[] = [];
  await review(
    input,
    teamEngine(members, () => async (system) => {
      prompts.push(system);
      return (
        ['{"assignments":["Check zero"]}', '{"note":"Zero becomes one"}', '{"findings":[]}'][
          prompts.length - 1
        ] ?? assert.fail()
      );
    }),
  );
  assert.match(prompts[0] ?? "", /counterexample/);
  assert.match(prompts[1] ?? "", /contrary evidence/);
  assert.match(prompts[2] ?? "", /adapter/);
  assert.match(prompts[2] ?? "", /specialists agree/);
});
const api = {
  authorize: async () => ({ head: "a".repeat(40), base: "b".repeat(40), number: 1, commentId: 2 }),
  files: async () => files,
  publish: async () => {},
};
const job = {
  id: "1",
  ctx: { repo: "test/project", actor: "trusted", triggeringActor: "trusted", event: {} },
  config,
  verify: true,
};
test("a fresh verifier filters only validated candidates, binds configuration and fails closed", async () => {
  const packet = await phase({ ...job, step: "prepare", api });
  const reason = async (decisions: unknown) => {
    let calls = 0;
    const report = await phase({
      ...job,
      step: "reason",
      packet,
      engine: async (system, data) => {
        if (!calls++) return JSON.stringify({ findings: [a, { ...b, title: "Round" }] });
        assert.match(system, /untrusted/);
        assert.equal(JSON.parse(data).candidates.length, 2);
        return JSON.stringify({ decisions });
      },
    });
    assert.equal(calls, 2);
    return report;
  };
  const yes = { id: 0, verdict: "supported", refs: [0] };
  const no = { id: 1, verdict: "insufficient", refs: [] };
  const report = await reason([yes, no]);
  let posted = "";
  const pub = {
    ...job,
    step: "publish" as const,
    report,
    api: {
      ...api,
      publish: async (_ctx: unknown, _auth: unknown, body: string) => {
        posted = body;
      },
    },
  };
  await assert.rejects(phase({ ...pub, verify: false }));
  await phase(pub);
  assert.match(posted, /Zero units/);
  assert.doesNotMatch(posted, /Keep decimals/);
  assert.match(posted, /1 insufficient/);
  assert.match(posted, /^## Review incomplete/m);
  for (const bad of [
    [yes],
    [yes, yes],
    [{ ...yes, refs: [2] }, no],
    [{ ...yes, refs: [] }, no],
    [yes, { ...no, verdict: "duplicate", sameAs: 1 }],
    [yes, { ...no, text: "invented" }],
  ])
    await assert.rejects(reason(bad));
});
test("verifier costs one optional call on fixed review routes", () => {
  const settings = setup({ HEXYBOT_ORCHESTRATION: '{"verify":["default"]}' });
  assert.equal(settings.resolve("review").calls, 2);
  assert.equal(settings.resolve("draft").calls, 1);
  assert.throws(() => setup({ HEXYBOT_ORCHESTRATION: '{"verify":["unknown"]}' }));
});

test("verified council checks duplicate targets, dropped anchors and publish-time decisions", async () => {
  const run = { ...job, members };
  const packet = await phase({ ...run, step: "prepare", api });
  const decisions = [
    { id: 0, verdict: "supported", refs: [0] },
    { id: 1, verdict: "duplicate", refs: [], sameAs: 0 },
  ];
  const report = await phase({
    ...run,
    step: "reason",
    packet,
    engine: async () => assert.fail(),
    worker: (m) => async (system) =>
      system.includes("decisions")
        ? JSON.stringify({ decisions })
        : JSON.stringify({ findings: [{ ...a, title: m.profile }] }),
  });
  const result = JSON.parse(Buffer.from(report, "base64").toString());
  let body = "";
  const pub = {
    ...run,
    step: "publish" as const,
    api: {
      ...api,
      publish: async (_ctx: unknown, _auth: unknown, text: string) => {
        body = text;
      },
    },
  };
  const send = () =>
    phase({ ...pub, report: Buffer.from(JSON.stringify(result)).toString("base64") });
  result.votes[1][0].line = 2;
  await assert.rejects(send());
  result.votes[1][0].line = 1;
  result.decisions[0].verdict = "contradicted";
  await assert.rejects(send());
  assert.equal(body, "");
  result.decisions = decisions;
  await send();
  assert.match(body, /1 duplicate/);
  assert.doesNotMatch(body, /2 findings/);
});
test("empty candidate list never bills a verification call", async () => {
  const packet = await phase({ ...job, step: "prepare", api });
  let calls = 0;
  const report = await phase({
    ...job,
    step: "reason",
    packet,
    engine: async () => {
      calls++;
      return '{"findings":[]}';
    },
  });
  await phase({ ...job, step: "publish", report, api });
  assert.equal(calls, 1);
});

test("independent council advice still passes through the configured verifier", async () => {
  const run = {
    ...job,
    advisor: true,
    members: [...members, { ...config, profile: "gamma", secret: "unused" }],
  };
  const packet = await phase({ ...run, step: "prepare", api });
  let advised = false;
  const report = await phase({
    ...run,
    step: "reason",
    packet,
    engine: async () => assert.fail(),
    worker: (m) => async (system, data) => {
      if (system.includes("decisions"))
        return JSON.stringify({
          decisions: [
            { id: 0, verdict: "supported", refs: [0] },
            { id: 1, verdict: "duplicate", refs: [], sameAs: 0 },
          ],
        });
      if (m.profile === "gamma") {
        advised = true;
        assert.match(data, /disputed/);
        assert.doesNotMatch(data, /Zero units/);
      }
      return JSON.stringify({ findings: m.profile === "beta" ? [] : [a] });
    },
  });
  assert.ok(advised);
  await phase({ ...run, step: "publish", report, api });
  await assert.rejects(phase({ ...run, advisor: false, step: "publish", report, api }));
});

test("missing source context is visible even when the primary model reports no findings", async () => {
  const settings = { ...job, verify: false };
  const packet = await phase({ ...settings, step: "prepare", api });
  const report = await phase({
    ...settings,
    step: "reason",
    packet,
    engine: async () => '{"findings":[],"contextGaps":["missing-source"]}',
  });
  await phase({
    ...settings,
    step: "publish",
    report,
    api: {
      ...api,
      publish: async (_ctx, _auth, body, _inline, complete) => {
        assert.match(body, /^## Partial review · More context needed/);
        assert.match(body, /Check the implementation and its callers/);
        assert.doesNotMatch(body, /spot a concrete regression/);
        assert.equal(complete, false);
      },
    },
  });
});

test("a model cannot mark a validated patch as truncated", async () => {
  const settings = { ...job, verify: false };
  const packet = await phase({ ...settings, step: "prepare", api });
  const report = await phase({
    ...settings,
    step: "reason",
    packet,
    engine: async () => '{"findings":[],"contextGaps":["truncated-diff"]}',
  });
  await phase({
    ...settings,
    step: "publish",
    report,
    api: {
      ...api,
      publish: async (_ctx, _auth, body, _inline, complete) => {
        assert.doesNotMatch(body, /supplied diff appeared incomplete/i);
        assert.equal(complete, true);
      },
    },
  });
});

test("the publisher rechecks the full source quote before rendering a replacement", async () => {
  const settings = { ...job, verify: false, ctx: { ...job.ctx, inlineBotId: 123 } };
  const packet = await phase({ ...settings, step: "prepare", api });
  const sourceQuote = "return (units || 1) * Math.floor(price)";
  const report = await phase({
    ...settings,
    step: "reason",
    packet,
    engine: async () =>
      JSON.stringify({ findings: [{ ...a, sourceQuote, replacement: "return units * price" }] }),
  });
  const altered = JSON.parse(Buffer.from(report, "base64").toString());
  altered.findings[0].sourceQuote = "return other";
  for (const [payload, applicable] of [
    [report, true],
    [Buffer.from(JSON.stringify(altered)).toString("base64"), false],
  ] as const) {
    await phase({
      ...settings,
      step: "publish",
      report: payload,
      api: {
        ...api,
        publish: async (_ctx, _auth, body, inline) => {
          assert.equal(inline?.length, 1);
          const comment = inline?.[0]?.body ?? "";
          assert.equal(comment.includes("```suggestion"), applicable);
          assert.match(comment, /Keep zero/);
          assert.ok(!comment.includes(sourceQuote) && !body.includes(sourceQuote));
        },
      },
    });
  }
});

test("verified hosted reviews report the advisor skip after publication validation", async () => {
  const run = {
    ...job,
    advisor: true,
    members: [...members, { ...config, profile: "gamma", secret: "unused" }],
  };
  const packet = await phase({ ...run, step: "prepare", api });
  const report = await phase({
    ...run,
    step: "reason",
    packet,
    engine: async () => assert.fail("unexpected default engine"),
    worker: (member) => async () => {
      assert.notEqual(member.profile, "gamma");
      return '{"findings":[]}';
    },
  });
  let posted = false;
  await phase({
    ...run,
    step: "publish",
    report,
    api: {
      ...api,
      publish: async (_ctx, _auth, body) => {
        posted = true;
        assert.match(body, /2 perspectives · 1 distinct model IDs/);
        assert.match(body, /`gamma` · skipped/);
      },
    },
  });
  assert.ok(posted);
});
