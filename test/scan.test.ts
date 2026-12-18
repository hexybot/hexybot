import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { escapeMessage } from "../src/core.ts";
import { scan } from "../src/maintenance/scan.ts";

const sha = "a".repeat(40);
test("messages escape literal backslashes and markdown, and workflows select static secret names", () => {
  assert.equal(escapeMessage("\\*a*"), "\\\\\\*a\\*");
  for (const file of [".github/workflows/hexybot.yml", "examples/review.yml"])
    assert.doesNotMatch(readFileSync(file, "utf8"), /secrets\s*\[/);
});
function report(status = 200, commit = sha, more = false) {
  return scan("org/repo", "main", sha, "test", async (url, init) => {
    assert.equal(init?.method, "GET");
    assert.equal(init.redirect, "error");
    const path = new URL(String(url));
    assert.equal(path.searchParams.get("ref"), "refs/heads/main");
    if (status !== 200) return new Response(null, { status });
    if (path.pathname.endsWith("/analyses"))
      return Response.json([
        { commit_sha: commit, error: "", category: "js", tool: { name: "scanner" } },
      ]);
    return Response.json(
      ["medium", "critical", null].map((severity, i) => ({
        number: i + 1,
        state: "open",
        rule: {
          security_severity_level: severity,
          severity: "warning",
          description: "DO NOT EXPORT",
        },
        most_recent_instance: { location: { path: "private" } },
      })),
      { headers: more ? { link: '<bad>; rel="next"' } : {} },
    );
  });
}
test("scan ranks current alerts and omits all supplied text", async () => {
  const r = await report();
  assert.equal(r.coverage, "current");
  assert.deepEqual(
    r.alerts.map((a) => a.number),
    [2, 1, 3],
  );
  assert.doesNotMatch(JSON.stringify(r), /private|EXPORT/);
});
test("denial, stale analysis and truncation never mean clean", async () => {
  assert.equal((await report(403)).coverage, "unavailable");
  assert.equal((await report(200, "b".repeat(40))).coverage, "stale");
  assert.equal((await report(200, sha, true)).coverage, "partial");
});
