import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildHandoff,
  fetchReleases,
  policy,
  prepare,
  publishReviewPr,
  sanitizeGitError,
  stableReleases,
} from "../scripts/upstream.ts";

const config = {
  ownerId: 11,
  repositoryId: 22,
  source: "sample/editor",
  sourceId: 33,
  branch: "develop",
  directory: "overlay",
  stable: false,
};
const a = "a".repeat(40),
  b = "b".repeat(40);

test("only the enrolled destination can use a public source and a simple overlay path", () => {
  assert.deepEqual(policy(config, "11", "22"), config);
  for (const bad of [
    { ownerId: 44 },
    { repositoryId: 33 },
    { directory: ".github" },
    { directory: "../escape" },
    { source: "other/.." },
    { branch: "--all" },
    { sourceId: 0 },
    { stable: "true" },
  ]) {
    assert.throws(() => policy({ ...config, ...bad }, "11", "22"));
  }
});

test("stable discovery peels tags, skips previews, refuses moves and requires the baseline", () => {
  const rows = [
    {
      tag_name: "v2.0.0-rc.1",
      published_at: "2026-03-01T00:00:00Z",
      prerelease: true,
      draft: false,
      id: 3,
    },
    {
      tag_name: "v1.0.1",
      published_at: "2026-02-01T00:00:00Z",
      prerelease: false,
      draft: false,
      id: 2,
    },
    {
      tag_name: "v1.0.0",
      published_at: "2026-01-01T00:00:00Z",
      prerelease: false,
      draft: false,
      id: 1,
    },
  ];
  const tags = [
    `${a}\trefs/tags/v1.0.0`,
    `${a}\trefs/tags/v1.0.1`,
    `${b}\trefs/tags/v1.0.1^{}`,
  ].join("\n");
  const baseline = `v1.0.0 ${a} 1\n`;
  const expected = `${baseline}v1.0.1 ${b} 2\n`;
  assert.equal(stableReleases(baseline, rows, tags), expected);
  assert.equal(stableReleases(baseline, [...rows].reverse(), tags), expected);
  assert.equal(stableReleases(expected, rows, tags), expected);
  assert.throws(() => stableReleases(baseline, rows.slice(0, 2), tags));
  assert.throws(() => stableReleases(baseline, rows, tags.replace(a, b)));
  assert.throws(() =>
    stableReleases(
      baseline,
      rows.slice(1).map((row) => ({ ...row, id: 6 })),
      tags,
    ),
  );
});

for (const stable of [false, true])
  test(`rebuild a candidate without running incoming code, stable=${stable}`, (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "upstream-"));
    t.after(() => rmSync(cwd, { force: true, recursive: true }));
    function git(...args: string[]) {
      return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      }).trim();
    }
    git("init", "-q", "--object-format=sha1");
    git("config", "user.name", "Tester");
    git("config", "user.email", "bot@example.invalid");
    const commit = (files: Record<string, string>, parent?: string) => {
      git("read-tree", "--empty");
      for (const [file, content] of Object.entries(files)) {
        const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
          input: content,
          cwd,
          encoding: "utf8",
        }).trim();
        git("update-index", "--add", "--cacheinfo", `100644,${blob},${file}`);
      }
      return git(
        "commit-tree",
        git("write-tree"),
        ...(parent ? ["-p", parent] : []),
        "-m",
        "example",
      );
    };
    const options = { ...config, stable, directory: stable ? "edge" : "overlay" };
    const original: Record<string, string> = { app: "one", db: "postgres", LICENSE: "terms" };
    if (stable) original[".github/workflows/publish.yml"] = "do not run";
    const base = commit(original);
    const history = stable ? `v1.0.0 ${a} 1\n` : "";
    const localFiles: Record<string, string> = {
      app: "one",
      db: "adapter",
      LICENSE: "terms",
      ".github/workflows/local.yml": "trusted",
      [`${options.directory}/upstream.sha`]: `${base}\n`,
    };
    if (stable) {
      localFiles[".github/upstream-workflows/publish.yml"] = "do not run";
      localFiles["edge/stable.txt"] = history;
    }
    const local = commit(localFiles); // Deliberately unrelated history.
    const run = (head: string, previous?: string, records = history) =>
      prepare(cwd, options, local, head, records, previous);
    assert.equal(run(base), undefined);
    if (stable) assert.ok(run(base, undefined, `${history}v1.0.1 ${b} 2\n`));
    const head = commit({ ...original, app: "two", ".github/workflows/local.yml": "evil" }, base);
    const first = run(head);
    assert.ok(first);
    assert.equal(git("show", `${first}:db`), "adapter");
    assert.equal(git("show", `${first}:app`), "two");
    assert.equal(git("show", `${first}:.github/workflows/local.yml`), "trusted");
    assert.equal(git("show", `${first}:.github/upstream-workflows/local.yml`), "evil");
    assert.equal(run(head, first), undefined);
    const next = commit({ ...original, app: "three" }, head);
    const refreshed = run(next, first);
    assert.ok(refreshed);
    assert.equal(git("rev-parse", `${refreshed}^`), first);
    assert.throws(() => run(head, refreshed));
    assert.throws(() => run(next, commit({ ...localFiles, extra: "human" }, first)));
    assert.throws(() => run(commit({ ...original, app: "orphan" })));
    for (const path of [
      "db",
      "LICENSE",
      `${options.directory}/foo`,
      ".hexybot/policy",
      ".github/upstream-workflows/build.yml",
    ]) {
      assert.throws(() => run(commit({ ...original, [path]: "changed" }, base)), path);
    }
  });

test("only a default-branch dispatch or schedule can prepare a public candidate", async () => {
  const { destination } = await import("../scripts/upstream.ts");
  const project = {
    id: 22,
    full_name: "org/demo",
    private: false,
    owner: { id: 11 },
    default_branch: "main",
  };
  assert.equal(destination(config, project, "org/demo", "refs/heads/main", "schedule"), "main");
  for (const [event, ref, repository] of [
    ["pull_request_target", "refs/heads/main", project],
    ["workflow_dispatch", "refs/heads/topic", project],
    ["schedule", "refs/heads/main", { ...project, private: true }],
    ["schedule", "refs/heads/main", { ...project, id: 23 }],
  ] as const) {
    assert.throws(() => destination(config, repository, "org/demo", ref, event));
  }
});

test("policy validates optional fetch depths and stable branch", () => {
  const extended = {
    ...config,
    stable: true,
    stableBranch: "hexybot/stable",
    upstreamDepth: 1024,
    downstreamDepth: 128,
  };
  assert.deepEqual(policy(extended, "11", "22"), extended);
  assert.throws(() => policy({ ...extended, upstreamDepth: 0 }, "11", "22"));
  assert.throws(() => policy({ ...extended, downstreamDepth: 999999 }, "11", "22"));
  assert.throws(() => policy({ ...extended, stableBranch: "../escape" }, "11", "22"));
});

test("sanitizeGitError keeps useful stderr while stripping credentials and control chars", () => {
  const cleaned = sanitizeGitError(
    "merge-tree",
    "fatal: https://x-access-token:ghp_secret123@github.com/org/repo.git failed\r\nCONFLICT (content): Merge conflict in src/app.ts\u0007",
  );
  assert.match(cleaned, /CONFLICT \(content\): Merge conflict in src\/app\.ts/);
  assert.doesNotMatch(cleaned, /ghp_secret123/);
  assert.equal(cleaned.includes("\u0007"), false);
});

test("fetchReleases paginates past 100 entries up to maxPages", () => {
  const seen: string[] = [];
  const rows = fetchReleases(
    (suffix) => {
      seen.push(suffix);
      if (suffix.endsWith("&page=1")) return Array.from({ length: 100 }, (_, i) => ({ id: i + 1 }));
      return [{ id: 101 }];
    },
    { maxPages: 3 },
  );
  assert.deepEqual(seen, ["/releases?per_page=100&page=1", "/releases?per_page=100&page=2"]);
  assert.equal(rows.length, 101);
});

test("publishReviewPr creates, updates and surfaces 403 org blocks clearly", async () => {
  const requests: { method: string; url: string; body?: Record<string, unknown> }[] = [];
  let existing: { number: number; html_url: string }[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    requests.push({ method, url, body });
    if (method === "GET") return Response.json(existing);
    if (method === "POST") {
      existing = [{ number: 12, html_url: "https://github.com/org/demo/pull/12" }];
      return Response.json(existing[0], { status: 201 });
    }
    return Response.json(existing[0], { status: 200 });
  };
  const input = {
    repo: "org/demo",
    owner: "org",
    base: "canary",
    head: "hexybot/upstream",
    title: "Track sample/editor at bbbbbbbbbbbb",
    body: "Compare: https://github.com/sample/editor/compare/a...b",
    token: "app-tok",
    request,
  };
  const created = await publishReviewPr(input);
  assert.deepEqual(created, {
    number: 12,
    url: "https://github.com/org/demo/pull/12",
    action: "created",
  });
  const updated = await publishReviewPr({ ...input, title: "Track sample/editor at cccccccccccc" });
  assert.deepEqual(updated, {
    number: 12,
    url: "https://github.com/org/demo/pull/12",
    action: "updated",
  });
  assert.equal(requests[3]?.method, "PATCH");
  await assert.rejects(
    publishReviewPr({
      ...input,
      request: async () => new Response("blocked", { status: 403 }),
    }),
    /403|not permitted/i,
  );
});

test("buildHandoff emits validated conflict payload matching downstream parser", () => {
  const handoff = buildHandoff({
    source: "sample/editor",
    branch: "hexybot/upstream",
    base: a,
    head: b,
    reason: "conflict",
    conflicts: ["src/server.ts"],
    protectedPaths: ["cloudflare/custom.ts"],
  });
  assert.equal(handoff.kind, "upstream-handoff");
  assert.equal(handoff.compareUrl, `https://github.com/sample/editor/compare/${a}...${b}`);
  assert.deepEqual(handoff.conflicts, ["src/server.ts"]);
});
