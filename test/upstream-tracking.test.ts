import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { policy, prepare, stableReleases } from "../scripts/upstream.ts";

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
