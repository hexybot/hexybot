import assert from "node:assert/strict";
import test from "node:test";
import { investigate } from "../src/maintenance/index.ts";

function fake(routes: Record<string, unknown>, links: Record<string, string> = {}): typeof fetch {
  return (async (input) => {
    const url = new URL(String(input));
    const body = routes[url.pathname + url.search];
    assert.notEqual(body, undefined, `unexpected request ${url.pathname + url.search}`);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { link: links[url.pathname] ?? "" },
    });
  }) as typeof fetch;
}

const config = { repo: "acme/widget" };

test("reports failed workflow runs and marks truncated pagination incomplete", async () => {
  const result = await investigate(
    "ci",
    config,
    "fake",
    fake(
      {
        "/repos/acme/widget/actions/runs?per_page=100": {
          workflow_runs: [
            {
              id: 17,
              name: "Build",
              conclusion: "failure",
              html_url: "https://github.com/acme/widget/actions/runs/17",
            },
          ],
        },
      },
      {
        "/repos/acme/widget/actions/runs":
          '<https://api.github.com/repos/acme/widget/actions/runs?page=2>; rel="next"',
      },
    ),
  );
  assert.equal(result.incomplete, true);
  assert.match(result.summary, /Build/);
});

test("reports blocked Dependabot PRs without trusting arbitrary author", async () => {
  const result = await investigate(
    "dependencies",
    config,
    "fake",
    fake({
      "/repos/acme/widget/pulls?state=open&per_page=100": [
        {
          number: 4,
          title: "Bump lodash",
          user: { login: "dependabot[bot]", type: "Bot" },
          mergeable_state: "blocked",
          html_url: "https://github.com/acme/widget/pull/4",
        },
      ],
    }),
  );
  assert.match(result.summary, /lodash/);
});

test("security evidence contains alert metadata only", async () => {
  const result = await investigate(
    "security",
    config,
    "fake",
    fake({
      "/repos/acme/widget/dependabot/alerts?state=open&per_page=100": [
        {
          number: 2,
          state: "open",
          dependency: {
            package: { name: "leftpad" },
            manifest_path: "package-lock.json",
            scope: "runtime",
          },
          security_advisory: { ghsa_id: "GHSA-test", severity: "high" },
          security_vulnerability: {
            vulnerable_version_range: "<2",
            first_patched_version: { identifier: "2" },
          },
        },
      ],
    }),
  );
  assert.match(result.summary, /GHSA-test/);
  assert.equal(JSON.stringify(result).includes("Authorization"), false);
});

test("upstream scans use the configured range in the upstream repository and count omissions", async () => {
  const result = await investigate(
    "upstream-scan",
    { ...config, upstream: "public/source", base: "v1.0", head: "v2.0" },
    "fake",
    fake({
      "/repos/public/source/compare/v1.0...v2.0?per_page=100": {
        total_commits: 3,
        commits: [{ sha: "cafebabe", commit: { message: "Preserve headers" } }],
      },
    }),
  );
  assert.equal(result.incomplete, true);
  assert.match(result.evidence.join(" "), /Preserve headers/);
});
test("fetches PR detail when the list omits merge state", async () => {
  const pr = { number: 5, title: "update", user: { login: "dependabot[bot]", type: "Bot" } };
  const r = await investigate(
    "dependencies",
    config,
    "fake",
    fake({
      "/repos/acme/widget/pulls?state=open&per_page=100": [pr],
      "/repos/acme/widget/pulls/5": { ...pr, mergeable_state: "dirty" },
    }),
  );
  assert.match(r.summary, /dirty/);
});

import { upstreamPatch } from "../src/maintenance/index.ts";

test("port only a bounded public forward diff with no downstream token", async () => {
  const source = { repo: "upstream/tool", base: "a".repeat(40), head: "b".repeat(40) };
  const request: typeof fetch = async (url, init) => {
    assert.equal(new Headers(init?.headers).has("authorization"), false);
    assert.equal(
      String(url),
      `https://api.github.com/repos/upstream/tool/compare/${source.base}...${source.head}`,
    );
    return Response.json({
      status: "ahead",
      files: [
        { filename: "src/a.ts", patch: "@@ -1 +1 @@\n-old\n+new", additions: 1, deletions: 1 },
      ],
    });
  };
  assert.match(await upstreamPatch(source, request), /src\/a.ts/);
  await assert.rejects(upstreamPatch({ ...source, head: "main" }, request));
  await assert.rejects(upstreamPatch(source, async () => Response.json({ status: "diverged" })));
});
