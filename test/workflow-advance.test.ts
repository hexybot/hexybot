import assert from "node:assert/strict";
import test from "node:test";
import { gitHash, treeHash } from "../src/drafts/tree.ts";
import { workflowAdvance } from "../src/sources/completion.ts";

test("a pinned workflow-only advance preserves the candidate, and rejects unrelated changes", async () => {
  const head = "1".repeat(40),
    base = "2".repeat(40),
    next = "3".repeat(40),
    path = ".github/workflows/check.yml";
  const data = new Map<string, unknown>();
  const entryFiles = ["package.json", "index.ts", "app.config.ts", "specs/api-app/openapi.yaml"];
  const seedFiles = [
    "scripts/maestro-seed-preflight.sh",
    "packages/expo-e2e/tests/fixtures/e2e-seed.cjs",
    "packages/expo-e2e/tests/helpers/e2e-seed.test.cjs",
  ];
  const removed = "maestro/subflows/login.yaml";
  function tree(
    app: string,
    workflow: string,
    separate = "9",
    dep = "6",
    workspace = dep,
    add = false,
    spec = "1",
    extra = "src/new.ts",
    ci = "a",
    entry = "a",
    seed = "a",
    executable = true,
  ) {
    const files = [
      ...seedFiles.map((path) => ({
        path,
        mode: path.endsWith(".sh") && executable ? ("100755" as const) : ("100644" as const),
        sha: seed.repeat(40),
        bytes: Buffer.alloc(0),
      })),
      ...(seed === "a"
        ? [{ path: removed, mode: "100644" as const, sha: head, bytes: Buffer.alloc(0) }]
        : []),
      ...entryFiles.map((path) => ({
        path,
        mode: "100644" as const,
        sha: entry.repeat(40),
        bytes: Buffer.alloc(0),
      })),
      {
        path: ".github/workflows/ci.yml",
        mode: "100644" as const,
        sha: ci.repeat(40),
        bytes: Buffer.alloc(0),
      },
      {
        path: "packages/expo-e2e/tests/example.spec.cjs",
        mode: "100644" as const,
        sha: spec.repeat(40),
        bytes: Buffer.alloc(0),
      },
      ...(add ? [{ path: extra, mode: "100644" as const, sha: base, bytes: Buffer.alloc(0) }] : []),
      ...["pnpm-lock.yaml", "pnpm-workspace.yaml"].map((path, i) => ({
        path,
        mode: "100644" as const,
        sha: (i ? workspace : dep).repeat(40),
        bytes: Buffer.alloc(0),
      })),
      {
        path: "src/other.ts",
        mode: "100644" as const,
        sha: separate.length === 40 ? separate : separate.repeat(40),
        bytes: Buffer.alloc(0),
      },
      { path: "app.ts", mode: "100644" as const, sha: app.repeat(40), bytes: Buffer.alloc(0) },
      { path, mode: "100644" as const, sha: workflow.repeat(40), bytes: Buffer.alloc(0) },
    ];
    const sha = treeHash(files);
    data.set("/git/trees/" + sha + "?recursive=1", {
      sha,
      truncated: false,
      tree: [
        ...[
          ...(add && extra.startsWith("assets/") ? ["assets", "assets/Home Images"] : []),
          "scripts",
          "maestro",
          "maestro/subflows",
          "packages/expo-e2e/tests/fixtures",
          "packages/expo-e2e/tests/helpers",
          "specs",
          "specs/api-app",
          "docs",
          "docs/api",
          "packages",
          "packages/expo-e2e",
          "packages/expo-e2e/tests",
          "src",
          ".github",
          ".github/workflows",
        ].map((path) => ({
          path,
          type: "tree",
          mode: "040000",
          sha: head,
        })),
        ...files.map((f) => ({ ...f, type: "blob", size: 0 })),
      ],
    });
    return sha;
  }
  const blob = (text: string) => {
    const bytes = Buffer.from(text),
      sha = gitHash("blob", bytes);
    data.set("/git/blobs/" + sha, { sha, encoding: "base64", content: bytes.toString("base64") });
    return sha;
  };
  const original = "top\na\nb\nc\nold\nd\ne\nf\nend";
  const draft = original.replace("old", "new");
  const upstream = original.replace("top", "expanded\nheader");
  const shared = async (
    update: string,
    patch = draft,
    line = 5,
    suffix?: string,
    allow = true,
    later?: string,
    pins?: string[],
    prefixCommits?: string[],
    mergedBlobs?: { commit: string; line: number; sha: string }[],
  ) => {
    const dep = "5".repeat(40),
      tip = "6".repeat(40);
    const build = (text: string, workflow: string, lock: string) => {
      return tree("a", workflow, blob(text), lock);
    };
    const commits = [base, next, dep, tip];
    const trees = [
      build(original, "b", "6"),
      build(original, "d", "6"),
      build(original, "d", "7"),
      build(update, "d", "7"),
    ];
    const end = "7".repeat(40);
    if (suffix !== undefined) {
      commits.push(end);
      trees.push(build(suffix, "d", "7"));
    }
    if (later !== undefined) {
      commits.push("8".repeat(40));
      trees.push(build(later, "d", "7"));
    }
    const tail = commits.slice(4);
    const staged = build(patch, "b", "6");
    const entries = new Map(data);
    for (const [i, sha] of commits.entries()) {
      entries.set("/git/commits/" + sha, {
        sha,
        parents: [{ sha: commits[i - 1] }],
        tree: { sha: trees[i] },
      });
    }
    return workflowAdvance(
      { head, next, path },
      { head, base, tree: staged },
      async (p) => entries.get(p),
      {
        head,
        next: dep,
        sourceCommits: [tip],
        sharedLine: {
          commit: tip,
          path: "src/other.ts",
          line,
          prefixCommits,
          mergedBlobs,
          ...(suffix && allow ? { suffixCommit: pins ?? (later ? tail : end) } : {}),
        },
        ...(suffix
          ? {
              disjointCommits: tail,
              tooling: tail.map((commit) => ({ commit, paths: ["src/other.ts"] })),
            }
          : {}),
      },
    );
  };
  assert.deepEqual(await shared(upstream), {
    base: "6".repeat(40),
    tree: tree("a", "d", blob(upstream.replace("old", "new")), "7"),
  });
  await assert.rejects(shared(original + "\n" + upstream));
  await assert.rejects(shared(upstream.replace("b\n", "context\n")));
  await assert.rejects(shared(upstream.replace("old", "changed")));
  await assert.rejects(shared(upstream.replace("end", "edited")));
  await assert.rejects(shared(upstream, draft.replace("top", "extra")));
  await assert.rejects(shared(upstream, draft, 4));
  const below = upstream + "\nmore";
  assert.deepEqual(await shared(upstream, draft, 5, below), {
    base: "7".repeat(40),
    tree: tree("a", "d", blob(below.replace("old", "new")), "7"),
  });
  const lastEdit = below + "\nlast";
  const firstPin = "7".repeat(40),
    lastPin = "8".repeat(40);
  assert.deepEqual(await shared(upstream, draft, 5, below, true, lastEdit), {
    base: lastPin,
    tree: tree("a", "d", blob(lastEdit.replace("old", "new")), "7"),
  });
  const above = "intro\n" + below;
  const both = above + "\nfooter";
  const pin = { commit: lastPin, line: 7, sha: blob(both.replace("old", "new")) };
  const mixed = (text: string, pins = [pin]) =>
    shared(upstream, draft, 5, below, true, text, [firstPin], undefined, pins);
  assert.deepEqual(await mixed(both), { base: lastPin, tree: tree("a", "d", pin.sha, "7") });
  await assert.rejects(mixed(both, [{ ...pin, line: 6 }]));
  await assert.rejects(mixed(both, [{ ...pin, sha: base }]));
  await assert.rejects(mixed(both, [pin, pin]));
  await assert.rejects(mixed(both, [{ ...pin, commit: firstPin }]));
  for (const changed of [
    both.replace("b\n", "other\n"),
    both.replace("old", "other"),
    both + "\n" + below,
  ])
    await assert.rejects(mixed(changed, [{ ...pin, sha: blob(changed.replace("old", "new")) }]));
  const prefix = (text: string, pins = [lastPin]) =>
    shared(upstream, draft, 5, below, true, text, [firstPin], pins);
  assert.deepEqual(await prefix(above), {
    base: lastPin,
    tree: tree("a", "d", blob(above.replace("old", "new")), "7"),
  });
  await assert.rejects(prefix(above, [firstPin, lastPin]));
  await assert.rejects(prefix(above, [lastPin, lastPin]));
  await assert.rejects(prefix(above.replace("old", "changed")));
  await assert.rejects(prefix(above.replace("more", "changed")));
  await assert.rejects(prefix(above.replace("b\n", "changed\n")));
  await assert.rejects(shared(upstream, draft, 5, below, true, above));
  for (const pins of [
    [firstPin],
    [lastPin],
    [firstPin, firstPin, lastPin],
    [lastPin, firstPin],
    [],
  ])
    await assert.rejects(shared(upstream, draft, 5, below, true, lastEdit, pins));
  await assert.rejects(shared(upstream, draft, 5, below, true, lastEdit.replace("old", "changed")));
  await assert.rejects(shared(upstream, draft, 5, below.replace("old", "changed"), true, lastEdit));
  await assert.rejects(shared(upstream, draft, 5, below, false));
  for (const word of ["header", "old", "f"])
    await assert.rejects(shared(upstream, draft, 5, below.replace(word, "edited")));
  await assert.rejects(shared(upstream, draft, 5, below + "\n" + upstream));
  const old = tree("a", "b"),
    candidate = tree("c", "b"),
    updated = tree("a", "d"),
    expected = tree("c", "d");
  data.set("/git/commits/" + base, { sha: base, tree: { sha: old } });
  const change = { sha: next, parents: [{ sha: base }], tree: { sha: updated } };
  data.set("/git/commits/" + next, change);
  const check = (sha = candidate) =>
    workflowAdvance({ head, next, path }, { head, base, tree: sha }, async (p) => data.get(p));
  assert.deepEqual(await check(), { base: next, tree: expected });
  const last = "4".repeat(40);
  data.set("/git/commits/" + last, {
    sha: last,
    parents: [{ sha: next }],
    tree: { sha: tree("a", "f") },
  });
  const chain = () =>
    workflowAdvance(
      { head, next: last, path, via: [next] },
      { head, base, tree: candidate },
      async (p) => data.get(p),
    );
  assert.deepEqual(await chain(), { base: last, tree: tree("c", "f") });
  const deps = "5".repeat(40);
  const dependency = {
    sha: deps,
    parents: [{ sha: last }],
    tree: { sha: tree("a", "f", "9", "7") },
  };
  data.set("/git/commits/" + deps, dependency);
  const upgrade = (sha = candidate, expected = head) =>
    workflowAdvance(
      { head, next: last, path, via: [next] },
      { head, base, tree: sha },
      async (p) => data.get(p),
      { head: expected, next: deps },
    );
  assert.deepEqual(await upgrade(), { base: deps, tree: tree("c", "f", "9", "7") });
  const later = "6".repeat(40);
  const appUpdate = {
    sha: later,
    parents: [{ sha: deps }],
    tree: { sha: tree("a", "f", "8", "7", "7", true) },
  };
  data.set("/git/commits/" + later, appUpdate);
  const follow = (source = candidate) =>
    workflowAdvance(
      { head, next: last, path, via: [next] },
      { head, base, tree: source },
      async (p) => data.get(p),
      { head, next: deps, sourceCommits: [later] },
    );
  assert.deepEqual(await follow(), { base: later, tree: tree("c", "f", "8", "7", "7", true) });
  const artwork = "7".repeat(40);
  const pinned = (target: string, source = candidate, commits = [artwork]) => {
    data.set("/git/commits/" + artwork, {
      sha: artwork,
      parents: [{ sha: later }],
      tree: { sha: target },
    });
    return workflowAdvance(
      { head, next: last, path, via: [next] },
      { head, base, tree: source },
      async (p) => data.get(p),
      { head, next: deps, sourceCommits: [later], disjointCommits: commits },
    );
  };
  const art = "assets/Home Images/banner.png";
  const swapped = tree("a", "f", "8", "7", "7", true, "1", art);
  assert.deepEqual(await pinned(swapped), {
    base: artwork,
    tree: tree("c", "f", "8", "7", "7", true, "1", art),
  });
  assert.deepEqual(await pinned(tree("a", "f", "8", "7")), {
    base: artwork,
    tree: tree("c", "f", "8", "7"),
  });
  await assert.rejects(pinned(swapped, tree("c", "b", "9", "6", "6", true, "1", art)));
  await assert.rejects(pinned(tree("a", "f", "8", "7", "7", true, "1", "assets/run.sh")));
  await assert.rejects(pinned(tree("a", "e", "8", "7")));
  await assert.rejects(pinned(swapped, candidate, [artwork, artwork]));
  const extended = [artwork];
  for (let i = 1; i <= 24; i++) {
    const sha = i.toString(16).padStart(40, "0");
    data.set("/git/commits/" + sha, {
      sha,
      parents: [{ sha: extended.at(-1) }],
      tree: { sha: tree("a", "f", i % 2 ? "9" : "8", "7", "7", true, "1", art) },
    });
    extended.push(sha);
  }
  assert.deepEqual(await pinned(swapped, candidate, extended.slice(0, 24)), {
    base: extended[23],
    tree: tree("c", "f", "9", "7", "7", true, "1", art),
  });
  await assert.rejects(pinned(swapped, candidate, extended));
  extended.splice(10, 1);
  await assert.rejects(pinned(swapped, candidate, extended));
  const tooling = (
    file: string,
    paths: string[],
    commit = artwork,
    workflow = "f",
    ci = "a",
    entry = "a",
    lock = "7",
    seed = "a",
    executable = true,
  ) => {
    const sha = tree("a", workflow, "8", lock, "7", true, "1", file, ci, entry, seed, executable);
    data.set("/git/commits/" + artwork, { sha: artwork, parents: [{ sha: deps }], tree: { sha } });
    return workflowAdvance(
      { head, next: last, path, via: [next] },
      { head, base, tree: candidate },
      async (p) => data.get(p),
      { head, next: deps, disjointCommits: [artwork], tooling: [{ commit, paths }] },
    );
  };
  const manifest = ["src/other.ts", "TESTING.md"];
  const seedPaths = [...manifest, ...seedFiles, removed];
  const seedCheck = (paths: string[], executable = true) =>
    tooling("TESTING.md", paths, artwork, "f", "a", "a", "7", "b", executable);
  assert.deepEqual(await seedCheck(seedPaths), {
    base: artwork,
    tree: tree("c", "f", "8", "7", "7", true, "1", "TESTING.md", "a", "a", "b"),
  });
  await assert.rejects(seedCheck(seedPaths, false));
  await assert.rejects(seedCheck(seedPaths.slice(0, -1)));
  for (const file of ["scripts/maestro-other.sh", "packages/expo-e2e/tests/helpers/new.cjs"])
    await assert.rejects(tooling(file, ["src/other.ts", file]));
  const note = "docs/api/sync.md";
  assert.deepEqual(await tooling(note, ["src/other.ts", note]), {
    base: artwork,
    tree: tree("c", "f", "8", "7", "7", true, "1", note),
  });
  await assert.rejects(tooling("docs/api/run.js", ["src/other.ts", "docs/api/run.js"]));
  assert.deepEqual(await tooling("TESTING.md", manifest), {
    base: artwork,
    tree: tree("c", "f", "8", "7", "7", true, "1", "TESTING.md"),
  });
  assert.deepEqual(
    await tooling("TESTING.md", [...manifest, ...entryFiles], artwork, "f", "a", "b"),
    { base: artwork, tree: tree("c", "f", "8", "7", "7", true, "1", "TESTING.md", "a", "b") },
  );
  await assert.rejects(tooling("TESTING.md", manifest, artwork, "f", "a", "b"));
  await assert.rejects(tooling("other.config.ts", ["src/other.ts", "other.config.ts"]));
  await assert.rejects(tooling("TESTING.md", ["TESTING.md"]));
  await assert.rejects(tooling("TESTING.md", [...manifest, path], artwork, "e"));
  assert.deepEqual(
    await tooling("TESTING.md", [...manifest, ".github/workflows/ci.yml"], artwork, "f", "c"),
    {
      base: artwork,
      tree: tree("c", "f", "8", "7", "7", true, "1", "TESTING.md", "c"),
    },
  );
  await assert.rejects(tooling("TESTING.md", [...manifest, "TESTING.md"]));
  await assert.rejects(tooling("new-package.json", ["src/other.ts", "new-package.json"]));
  const paired = [...manifest, ...entryFiles, "pnpm-lock.yaml"];
  assert.deepEqual(await tooling("TESTING.md", paired, artwork, "f", "a", "b", "8"), {
    base: artwork,
    tree: tree("c", "f", "8", "8", "7", true, "1", "TESTING.md", "a", "b"),
  });
  await assert.rejects(
    tooling("TESTING.md", [...manifest, "pnpm-lock.yaml"], artwork, "f", "a", "a", "8"),
  );
  await assert.rejects(tooling("TESTING.md", paired, artwork, "f", "a", "a", "8"));
  await assert.rejects(
    tooling("TESTING.md", [...manifest, ...entryFiles], artwork, "f", "a", "b", "8"),
  );
  await assert.rejects(tooling("TESTING.md", [...manifest, "README.md"]));
  await assert.rejects(tooling("TESTING.md", manifest, deps));
  await assert.rejects(tooling(".env", ["src/other.ts", ".env"]));
  await assert.rejects(
    tooling(".github/workflows/new.yml", ["src/other.ts", ".github/workflows/new.yml"]),
  );
  await assert.rejects(follow(tree("c", "b", "9", "6", "6", true)));
  await assert.rejects(follow(tree("c", "b", "7")));
  appUpdate.tree.sha = tree("a", "f", "8", "7", "7", false, "2");
  assert.deepEqual(await follow(), {
    base: later,
    tree: tree("c", "f", "8", "7", "7", false, "2"),
  });
  await assert.rejects(follow(tree("c", "b", "9", "6", "6", false, "3")));
  for (const extra of ["new.spec.cjs", "helper.cjs", "nested/example.spec.cjs"]) {
    appUpdate.tree.sha = tree(
      "a",
      "f",
      "8",
      "7",
      "7",
      true,
      "1",
      "packages/expo-e2e/tests/" + extra,
    );
    await assert.rejects(follow());
  }
  appUpdate.tree.sha = tree("a", "f", "8", "8");
  await assert.rejects(follow());
  appUpdate.tree.sha = tree("a", "d", "8", "7");
  await assert.rejects(follow());
  appUpdate.tree.sha = tree("a", "f", "8", "7");
  appUpdate.parents = [{ sha: last }];
  await assert.rejects(follow());
  await assert.rejects(upgrade(candidate, base));
  await assert.rejects(upgrade(tree("c", "b", "9", "8")));
  dependency.tree.sha = tree("a", "f", "8", "7");
  await assert.rejects(upgrade());
  dependency.tree.sha = tree("a", "f", "9", "7", "6");
  await assert.rejects(upgrade());
  await assert.rejects(check(tree("c", "e")));
  change.tree.sha = tree("e", "d");
  await assert.rejects(check());
  await assert.rejects(chain());
  change.tree.sha = updated;
  change.tree.sha = tree("a", "b", "8");
  data.set("/git/commits/" + last, {
    sha: last,
    parents: [{ sha: next }],
    tree: { sha: tree("a", "f", "8") },
  });
  const separate = (source: string, paths: string[]) =>
    workflowAdvance(
      { head, next: last, path, via: [next], sourceChanges: [{ commit: next, paths }] },
      { head, base, tree: source },
      async (p) => data.get(p),
    );
  await assert.rejects(chain());
  assert.deepEqual(await separate(candidate, ["src/other.ts"]), {
    base: last,
    tree: tree("c", "f", "8"),
  });
  await assert.rejects(separate(tree("c", "b", "7"), ["src/other.ts"]));
  await assert.rejects(separate(candidate, ["src/missing.ts"]));
  change.tree.sha = updated;
  change.parents = [{ sha: head }];
  await assert.rejects(check());
});

import { promotionBase } from "../src/sources/promotion.ts";

test("a historical PR base only qualifies with an independently pinned live target", () => {
  const pull = { baseRefOid: "old", baseRef: { target: { oid: "new" } } };
  assert.equal(promotionBase(pull, "new"), false);
  assert.equal(promotionBase(pull, "new", ["first", "old"]), true);
  assert.equal(promotionBase(pull, "new", ["other"]), false);
  assert.equal(promotionBase(pull, "old", ["old"]), false);
});
