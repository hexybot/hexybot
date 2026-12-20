import assert from "node:assert/strict";
import test from "node:test";
import {
  createLedger,
  isUpstreamHandled,
  parseLedger,
  recordUpstreamItem,
  serializeLedger,
  transitionUpstreamItem,
} from "../src/tasks/upstream-ledger.ts";
import {
  fetchUpstreamPort,
  formatPortEvidence,
  parseUpstreamHandoff,
  parseUpstreamTarget,
  quarantineWorkflowPath,
  resolveUpstreamRange,
  updateUpstreamPin,
} from "../src/tasks/upstream-port.ts";
import { scanUpstream } from "../src/tasks/upstream-scan.ts";

const a = "a".repeat(40);
const b = "b".repeat(40);
const c = "c".repeat(40);

test("ledger enforces monotonic lifecycle and prevents duplicate proposals", () => {
  const ledger = createLedger("lobehub/lobehub", "canary");
  recordUpstreamItem(ledger, {
    kind: "commit",
    ref: a,
    title: "Fix streaming header",
    at: "2026-12-20T00:00:00Z",
  });
  assert.equal(isUpstreamHandled(ledger, "commit", a), false);
  transitionUpstreamItem(ledger, "commit", a, "proposed", {
    prNumber: 42,
    prUrl: "https://github.com/org/fork/pull/42",
    at: "2026-12-20T01:00:00Z",
  });
  assert.equal(isUpstreamHandled(ledger, "commit", a), true);
  assert.throws(() =>
    transitionUpstreamItem(ledger, "commit", a, "discovered", {
      at: "2026-12-20T02:00:00Z",
    }),
  );
  transitionUpstreamItem(ledger, "commit", a, "verified", { at: "2026-12-20T02:00:00Z" });
  transitionUpstreamItem(ledger, "commit", a, "merged", { at: "2026-12-20T03:00:00Z" });
  transitionUpstreamItem(ledger, "commit", a, "released", {
    tag: "v2.3.12",
    at: "2026-12-20T04:00:00Z",
  });
  transitionUpstreamItem(ledger, "commit", a, "deployed", {
    artifactDigest: `sha256:${"0".repeat(64)}`,
    at: "2026-12-20T05:00:00Z",
  });
  const roundTrip = parseLedger(serializeLedger(ledger));
  assert.deepEqual(roundTrip, ledger);
  assert.equal(roundTrip.items[0]?.status, "deployed");
  assert.throws(() =>
    recordUpstreamItem(ledger, {
      kind: "commit",
      ref: a,
      at: "2026-12-20T06:00:00Z",
    }),
  );
});

test("ledger allows retry after failed or blocked without losing history", () => {
  const ledger = createLedger("lobehub/lobehub", "canary");
  recordUpstreamItem(ledger, { kind: "commit", ref: b, at: "2026-12-20T00:00:00Z" });
  transitionUpstreamItem(ledger, "commit", b, "blocked", {
    reason: "Merge conflict in src/app.ts",
    at: "2026-12-20T01:00:00Z",
  });
  assert.equal(isUpstreamHandled(ledger, "commit", b), false);
  transitionUpstreamItem(ledger, "commit", b, "proposed", {
    prNumber: 9,
    at: "2026-12-20T02:00:00Z",
  });
  assert.equal(ledger.items[0]?.history.length, 2);
});

test("upstream-scan paginates commits, classifies risks and deduplicates handled items", async () => {
  const ledger = createLedger("lobehub/lobehub", "canary");
  recordUpstreamItem(ledger, { kind: "commit", ref: a, at: "2026-12-20T00:00:00Z" });
  transitionUpstreamItem(ledger, "commit", a, "proposed", { at: "2026-12-20T00:30:00Z" });
  transitionUpstreamItem(ledger, "commit", a, "merged", { at: "2026-12-20T01:00:00Z" });

  const calls: string[] = [];
  const request: typeof fetch = async (input) => {
    const url = new URL(String(input));
    calls.push(url.pathname + url.search);
    if (url.search.includes("page=2")) {
      return Response.json({
        total_commits: 2,
        commits: [{ sha: b, commit: { message: "Update workflow and lockfile" } }],
        files: [],
      });
    }
    return new Response(
      JSON.stringify({
        total_commits: 2,
        commits: [{ sha: a, commit: { message: "Already merged" } }],
        files: [
          { filename: ".github/workflows/release.yml", status: "modified" },
          { filename: "pnpm-lock.yaml", status: "modified" },
          { filename: "LICENSE", status: "modified" },
          { filename: "packages/database/migrations/001.sql", status: "added" },
          { filename: "cloudflare/custom.ts", status: "added" },
        ],
      }),
      {
        status: 200,
        headers: {
          link: '<https://api.github.com/repos/lobehub/lobehub/compare/x...y?per_page=100&page=2>; rel="next"',
        },
      },
    );
  };

  const scan = await scanUpstream(
    {
      repo: "org/fork",
      upstream: "lobehub/lobehub",
      base: "v1.0.0",
      head: "canary",
      protectedDir: "cloudflare",
    },
    "tok",
    { request, ledger, maxPages: 3 },
  );
  assert.equal(calls.length, 2);
  assert.equal(scan.incomplete, false);
  assert.deepEqual(
    scan.commits.map((item) => item.sha),
    [b],
  );
  assert.equal(scan.skippedHandled, 1);
  assert.deepEqual(scan.risks.sort(), [
    "license",
    "lockfile",
    "migration",
    "overlay-collision",
    "workflow",
  ]);
});

test("upstream-port handles >8 files, >3KB diffs, auth header, skipped files and formatting", async () => {
  const files = Array.from({ length: 12 }, (_, i) => ({
    filename: i === 10 ? ".github/workflows/ci.yml" : i === 11 ? "package.lock" : `src/f${i}.ts`,
    status: "modified",
    additions: i === 11 ? 0 : 1,
    deletions: i === 11 ? 0 : 1,
    patch:
      i === 11
        ? undefined
        : `@@ -1 +1 @@\n-const a = ${i}; // ${"x".repeat(420)}\n+const a = ${i + 1}; // ${"y".repeat(420)}`,
  }));
  const seenAuth: string[] = [];
  const request: typeof fetch = async (_url, init) => {
    seenAuth.push(new Headers(init?.headers).get("authorization") ?? "");
    return Response.json({
      status: "ahead",
      total_commits: 3,
      commits: [{ sha: c, commit: { message: "feat: larger port" } }],
      files,
    });
  };

  const port = await fetchUpstreamPort(
    { repo: "lobehub/lobehub", base: a, head: b },
    { request, token: "pub-token", maxFiles: 20, maxBytes: 32_000, protectedDir: "cloudflare" },
  );
  assert.deepEqual(seenAuth, ["Bearer pub-token"]);
  assert.equal(port.files.length, 11);
  assert.equal(port.skipped.length, 1);
  assert.equal(port.skipped[0]?.path, "package.lock");
  const wf = port.files.find((f) => f.path === ".github/workflows/ci.yml");
  assert.equal(wf?.quarantinedPath, ".github/upstream-workflows/ci.yml");

  const evidence = formatPortEvidence(port, 1200);
  assert.ok(evidence.length <= 1200);
  assert.match(evidence, /lobehub\/lobehub/);
  assert.match(evidence, /skipped: 1/);
});

test("upstream-port rejects non-pinned ranges, keeps repo pinned on override, parses handoff", () => {
  assert.deepEqual(parseUpstreamTarget({ repo: "lobehub/lobehub", base: a, head: b }), {
    repo: "lobehub/lobehub",
    base: a,
    head: b,
  });
  assert.throws(() => parseUpstreamTarget({ repo: "lobehub/lobehub", base: a, head: a }));
  assert.throws(() => parseUpstreamTarget({ repo: "../bad", base: a, head: b }));

  const fallback = { repo: "lobehub/lobehub", base: a, head: b };
  assert.deepEqual(resolveUpstreamRange(fallback, `${b}...${c}`), {
    repo: "lobehub/lobehub",
    base: b,
    head: c,
  });
  assert.deepEqual(resolveUpstreamRange(fallback, "other/repo"), fallback);
  assert.equal(
    quarantineWorkflowPath(".github/workflows/build.yml"),
    ".github/upstream-workflows/build.yml",
  );
  assert.equal(quarantineWorkflowPath("src/app.ts"), "src/app.ts");
  assert.equal(updateUpstreamPin(`${a}\n`, b), `${b}\n`);
  assert.throws(() => updateUpstreamPin(`${a}\n`, "not-a-sha"));

  const handoff = parseUpstreamHandoff(
    JSON.stringify({
      kind: "upstream-handoff",
      source: "lobehub/lobehub",
      branch: "canary",
      base: a,
      head: b,
      reason: "conflict",
      conflicts: ["src/server.ts"],
      protectedPaths: [],
      compareUrl: `https://github.com/lobehub/lobehub/compare/${a}...${b}`,
    }),
  );
  assert.equal(handoff.reason, "conflict");
  assert.deepEqual(handoff.conflicts, ["src/server.ts"]);
  assert.throws(() =>
    parseUpstreamHandoff(JSON.stringify({ kind: "wrong", source: "a/b", branch: "main" })),
  );
});
