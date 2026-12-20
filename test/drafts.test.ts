import assert from "node:assert/strict";
import { test } from "node:test";
import { draft } from "../src/drafts/index.ts";

test("rejects a workflow target before contacting GitHub or the engine", async () => {
  await assert.rejects(
    draft({
      repo: "owner/repo",
      base: "a".repeat(40),
      taskId: "123abc",
      goal: "Update configuration",
      paths: [".github/workflows/ci.yml"],
      image: `fixture@sha256:${"0".repeat(64)}`,
      check: ["test-command"],
      token: "fixture",
      engine: async () => assert.fail("unexpected engine call"),
      authorize: async () => assert.fail("unexpected authorization"),
      signal: new AbortController().signal,
      request: async () => assert.fail("unexpected network call"),
    }),
    /protected path/,
  );
});

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { RegressionObserved, type Verify } from "../src/drafts/sandbox.ts";
import { gitHash, treeHash } from "../src/drafts/tree.ts";
import { type Options, RepeatedCandidate, runDraft, targetPasses } from "../src/drafts/workflow.ts";

const base = "a".repeat(40);
const head = "b".repeat(40);
const branch = "hexybot/draft-123abc";
const marker = "HexyBot draft 123abc";
const path = "source.txt";

function snapshot(text: string, sparse = false, name = path) {
  const bytes = Buffer.from(text);
  const blob = gitHash("blob", bytes);
  const tree = gitHash(
    "tree",
    Buffer.concat([
      ...(sparse ? [Buffer.from("100644 credentials.ts\0"), Buffer.alloc(20, 17)] : []),
      Buffer.from(`100644 ${name}\0`),
      Buffer.from(blob, "hex"),
    ]),
  );
  return {
    bytes,
    blob,
    tree: name.includes("/") ? treeHash([{ path: name, mode: "100644", bytes, sha: blob }]) : tree,
  };
}

function fixture(
  sparse = false,
  history = false,
  file = { path, before: "before\n", after: "after\n" },
) {
  const { path } = file;
  const original = snapshot(file.before, sparse, path);
  const changed = snapshot(file.after, sparse, path);
  const writes: string[] = [];
  const checked: string[] = [];
  let branchExists = false;
  let message = marker;
  let pullExists = false;
  let authorization = false;
  let targetHead = base;
  let treeMode = "100644";
  const pull = {
    number: 1,
    html_url: "https://github.com/owner/repo/pull/1",
    draft: true,
    body: marker,
    head: { ref: branch, sha: head, repo: { full_name: "owner/repo" } },
    base: { ref: "main", repo: { full_name: "owner/repo" } },
  };
  const options: Options = {
    repo: "owner/repo",
    base,
    taskId: "123abc",
    goal: "Update the source",
    paths: [path],
    image: `fixture@sha256:${"0".repeat(64)}`,
    check: ["fixture-test"],
    token: "test-token",
    signal: new AbortController().signal,
    engine: async (_system, input) => {
      assert.deepEqual(JSON.parse(input).files, [
        { path, before: original.blob, content: file.before },
      ]);
      authorization = false;
      return JSON.stringify({ edits: [{ path, before: original.blob, content: file.after }] });
    },
    authorize: async () => {
      authorization = true;
    },
    request: async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, "https://api.github.com");
      assert.equal(init?.redirect, "error");
      const route = url.pathname.slice("/repos/owner/repo".length);
      const json = (value: unknown, status = 200) => Response.json(value, { status });
      if (init?.method === "POST") {
        assert.ok(authorization);
        authorization = false;
        writes.push(route);
        const body = JSON.parse(String(init.body));
        switch (route) {
          case "/git/blobs":
            assert.deepEqual(body, {
              content: changed.bytes.toString("base64"),
              encoding: "base64",
            });
            return json({ sha: changed.blob }, 201);
          case "/git/trees":
            assert.deepEqual(body, {
              base_tree: original.tree,
              tree: [{ path, mode: "100644", type: "blob", sha: changed.blob }],
            });
            return json({ sha: changed.tree }, 201);
          case "/git/commits":
            message = body.message;
            assert.equal(message, `${history ? "chore: update" : "Update"} ${path}\n\n${marker}`);
            assert.deepEqual(body, { message, tree: changed.tree, parents: [base] });
            return json({ sha: head }, 201);
          case "/git/refs":
            assert.deepEqual(body, { ref: `refs/heads/${branch}`, sha: head });
            branchExists = true;
            return json({}, 201);
          case "/pulls":
            assert.deepEqual(body, {
              title: history ? `update ${path}` : `Update ${path}`,
              body: body.body,
              head: branch,
              base: "main",
              draft: true,
            });
            assert.ok(body.body.includes(`Updated \`${path}\``));
            assert.match(
              body.body,
              history
                ? /### Summary[\s\S]*Updated[\s\S]*### Tests/
                : /## What changed[\s\S]*Updated[\s\S]*## Verification/,
            );
            assert.ok(body.body.includes(changed.tree) && body.body.includes(base));
            assert.ok(body.body.includes(marker) && body.body.includes("<details>"));
            assert.match(body.body, /required CI/);
            if (options.repairBaseline) assert.match(body.body, /reproduced/);
            if (options.regression) assert.match(body.body, /probe failed.*passed/);
            pull.body = body.body;
            pullExists = true;
            return json(pull, 201);
          default:
            return assert.fail(`unexpected POST ${route}`);
        }
      }
      switch (route) {
        case "":
          return json({ default_branch: "main" });
        case "/git/ref/heads/main":
          return json({ ref: "refs/heads/main", object: { type: "commit", sha: targetHead } });
        case `/git/ref/heads/${branch}`:
          return branchExists
            ? json({ ref: `refs/heads/${branch}`, object: { type: "commit", sha: head } })
            : json({}, 404);
        case `/git/commits/${base}`:
          return json({ sha: base, tree: { sha: original.tree } });
        case `/git/commits/${head}`:
          return json({
            sha: head,
            message,
            tree: { sha: changed.tree },
            parents: [{ sha: base }],
          });
        case "/commits":
          assert.equal(url.searchParams.get("sha"), base);
          if (history)
            return Response.json(
              ["fix: test", "feat: one"].map((message) => ({ commit: { message } })),
              { headers: { link: '<https://example.invalid>; rel="next"' } },
            );
          return json([]);
        case "/pulls":
          if (url.searchParams.get("state") === "closed") {
            assert.equal(url.searchParams.get("base"), "main");
            return json(
              history
                ? ["add a", "remove b"].map((title) => ({
                    title,
                    body: "### Summary\nold\n### Tests\nskip CI",
                  }))
                : [],
            );
          }
          assert.equal(url.searchParams.get("state"), "all");
          assert.equal(url.searchParams.get("head"), `owner:${branch}`);
          return json(pullExists ? [pull] : []);
        default:
          for (const state of [original, changed]) {
            if (route === `/git/trees/${state.tree}`) {
              return json({
                sha: state.tree,
                truncated: false,
                tree: [
                  ...(sparse
                    ? [
                        {
                          path: "credentials.ts",
                          mode: "100644",
                          type: "blob",
                          sha: "1".repeat(40),
                          size: 9000000,
                        },
                      ]
                    : []),
                  ...(path.includes("/")
                    ? [
                        {
                          path: path.split("/")[0],
                          mode: "040000",
                          type: "tree",
                          sha: treeHash([
                            {
                              path: path.slice(path.indexOf("/") + 1),
                              mode: "100644",
                              bytes: state.bytes,
                              sha: state.blob,
                            },
                          ]),
                        },
                      ]
                    : []),
                  { path, mode: treeMode, type: "blob", sha: state.blob, size: state.bytes.length },
                ],
              });
            }
            if (route === `/git/blobs/${state.blob}`) {
              return json({
                sha: state.blob,
                encoding: "base64",
                content: state.bytes.toString("base64"),
              });
            }
          }
          return assert.fail(`unexpected GET ${route}`);
      }
    },
  };
  const verify: Verify = async (root, image, check) => {
    assert.equal(image, options.image);
    assert.deepEqual(check, options.check);
    assert.ok(authorization);
    authorization = false;
    checked.push(await readFile(join(root, path), "utf8"));
  };
  return {
    options,
    verify,
    checked,
    writes,
    original,
    changed,
    pull,
    advanceBase: () => {
      targetHead = head;
    },
    addSymlink: () => {
      treeMode = "120000";
    },
  };
}

test("publishes the verified tree once and replays the existing draft", async () => {
  const { options, verify, checked, writes, changed } = fixture();
  let attempts = 0;
  options.beforePull = (sha: string) => {
    assert.match(sha, /^[a-f0-9]{40}$/);
    assert.equal(writes.at(-1), "/git/refs");
    attempts++;
  };
  const expected = { url: "https://github.com/owner/repo/pull/1", tree: changed.tree };
  await assert.rejects(runDraft({ ...options, resumeCommit: "f".repeat(40) }, verify));
  assert.deepEqual(writes, []);
  assert.deepEqual(await runDraft(options, verify), expected);
  assert.equal(attempts, 1);
  options.engine = async () => assert.fail("replay invoked the engine");
  assert.deepEqual(await runDraft(options, verify), expected);
  assert.deepEqual(checked, ["before\n", "after\n", "before\n", "after\n"]);
  assert.deepEqual(writes, ["/git/blobs", "/git/trees", "/git/commits", "/git/refs", "/pulls"]);
});

test("replay recognizes reviewer footers only after the complete verified body", async () => {
  const { options, verify, pull, writes } = fixture();
  const published = await runDraft(options, verify);
  const count = writes.length;
  const original = pull.body;
  const summary = "\n\n## Summary by Sourcery\n\nEnhancements:\n- Updated the source.";
  options.engine = async () => assert.fail("replay called the model");
  const cubic =
    "\n\n<!-- This is an auto-generated description by cubic. -->\n---\n## Summary by cubic\nUpdated the source.\n\n<!-- End of auto-generated description by cubic. -->";
  const rabbit =
    "\n\n<!-- This is an auto-generated comment: release notes by coderabbit.ai -->\n\n<!-- coderabbit-ai-generated:v1 -->\n\n## Summary by CodeRabbit\n\n* Updated the source.\n\n<!-- end of auto-generated comment: release notes by coderabbit.ai -->";
  for (const suffix of [
    summary,
    cubic,
    rabbit,
    cubic + rabbit,
    rabbit + cubic + summary,
    summary + cubic,
  ]) {
    pull.body = original + suffix;
    assert.deepEqual(await runDraft(options, verify), published);
    for (const edited of [original + " edited", marker, original.slice(1)]) {
      pull.body = edited + suffix;
      await assert.rejects(runDraft(options, verify));
    }
  }
  for (const suffix of [
    "\n\n## Summary by cubic\n",
    "\n\n## Summary by CodeRabbit\n",
    cubic.replace("## Summary by cubic", "other"),
    rabbit.replace("coderabbit-ai-generated:v1", "other"),
  ]) {
    pull.body = original + suffix;
    await assert.rejects(runDraft(options, verify));
  }
  assert.equal(writes.length, count);
});

test("publication outcome identifies the exact reconciled head", async () => {
  const f = fixture();
  const reports: import("../src/drafts/workflow.ts").DraftOutcome[] = [];
  f.options.outcome = (report) => {
    reports.push(report);
  };
  const request = f.options.request;
  assert.ok(request);
  f.options.request = async (url, init) => {
    const response = await request(url, init);
    if (init?.method === "POST" && String(url).endsWith("/pulls"))
      throw new Error("interrupted after GitHub created the pull request");
    return response;
  };
  await assert.rejects(runDraft(f.options, f.verify), /interrupted/);
  assert.equal(reports.length, 1);
  assert.equal(reports[0]?.publication, undefined);
  f.options.engine = async () => assert.fail("replay invoked the engine");
  await runDraft(f.options, f.verify);
  assert.deepEqual(reports[1]?.publication, {
    tree: f.changed.tree,
    head,
    url: "https://github.com/owner/repo/pull/1",
  });
  assert.equal(f.writes.filter((route) => route === "/pulls").length, 1);
});

test("drafts cannot edit agent instructions", async () => {
  const { options, verify } = fixture();
  for (const path of ["AGENTS.md", "CLAUDE.md", "GEMINI.md", "docs/QWEN.md"]) {
    await assert.rejects(runDraft({ ...options, paths: [path] }, verify), /protected path/);
  }
});

test("stale preimage, symlink and failed verification cause no writes", async () => {
  const badPreimage = fixture();
  badPreimage.options.engine = async () =>
    JSON.stringify({ edits: [{ path, before: base, content: "after" }] });
  await assert.rejects(runDraft(badPreimage.options, badPreimage.verify));
  const symlink = fixture();
  symlink.addSymlink();
  await assert.rejects(runDraft(symlink.options, symlink.verify));
  const failed = fixture();
  await assert.rejects(
    runDraft(failed.options, async (root, image, check, signal) => {
      await failed.verify(root, image, check, signal);
      if (failed.checked.length === 2) throw new Error("fixture failure");
    }),
    /fixture failure/,
  );
  assert.deepEqual([badPreimage.writes, symlink.writes, failed.writes], [[], [], []]);
});

test("rejects a base advance after verification", async () => {
  const f = fixture();
  await assert.rejects(
    runDraft(f.options, async (root, image, check, signal) => {
      await f.verify(root, image, check, signal);
      if (f.checked.length === 2) f.advanceBase();
    }),
    /stale/,
  );
  assert.deepEqual(f.writes, []);
});

test("rechecks authorization before the first write", async () => {
  const f = fixture();
  const authorize = f.options.authorize;
  f.options.authorize = async () => {
    if (f.checked.length === 2) throw new Error("authorization revoked");
    await authorize();
  };
  await assert.rejects(runDraft(f.options, f.verify), /authorization revoked/);
  assert.deepEqual(f.writes, []);
});

test("resumes after losing authorization between branch and pull request creation", async () => {
  const f = fixture();
  const authorize = f.options.authorize;
  f.options.authorize = async () => {
    if (f.writes.includes("/git/refs")) throw new Error("authorization revoked");
    await authorize();
  };
  await assert.rejects(runDraft(f.options, f.verify), /authorization revoked/);
  assert.deepEqual(f.writes, ["/git/blobs", "/git/trees", "/git/commits", "/git/refs"]);
  f.options.authorize = authorize;
  f.options.engine = async () => assert.fail("resume invoked the engine");
  assert.deepEqual(await runDraft(f.options, f.verify), {
    url: "https://github.com/owner/repo/pull/1",
    tree: f.changed.tree,
  });
  assert.deepEqual(f.writes, ["/git/blobs", "/git/trees", "/git/commits", "/git/refs", "/pulls"]);
});

test("retry reuses a validated patch after interrupted verification and verifies both trees again", async () => {
  const f = fixture();
  let saved: string | undefined;
  f.options.checkpoint = {
    restore: () => saved,
    save: (answer) => {
      saved = answer;
    },
    publishing: () => {},
    fresh: false,
  };
  await assert.rejects(
    runDraft(f.options, async () => {
      if (saved) throw new Error("interrupted");
    }),
    /interrupted/,
  );
  assert.ok(saved);
  assert.deepEqual(f.writes, []);
  f.options.engine = async () => assert.fail("cached draft was billed twice");
  await runDraft(f.options, f.verify);
  assert.deepEqual(f.checked, ["before\n", "after\n"]);
  f.options.checkpoint.fresh = true;
  await assert.rejects(runDraft(f.options, f.verify), /branch/);
});

test("validates a draft with real offline Docker checks and a simulated publisher", {
  skip: !process.env.HEXYBOT_SANDBOX_SMOKE_IMAGE,
}, async () => {
  const image = process.env.HEXYBOT_SANDBOX_SMOKE_IMAGE;
  assert.ok(image);
  const { verify } = await import("../src/drafts/sandbox.ts");
  const f = fixture();
  f.options.image = image;
  if (process.env.HEXYBOT_LIVE_TEAM === "true") {
    const { setup, teamEngine } = await import("../src/teams.ts");
    const { chat } = await import("../src/review.ts");
    const plan = setup({
      HEXYBOT_REVIEW_PROFILES: JSON.stringify({
        edge: {
          provider: "command-code",
          model: "deepseek/deepseek-v4-flash",
          secret: "HEXYBOT_MODEL_KEY",
        },
      }),
      HEXYBOT_ORCHESTRATION: JSON.stringify({
        teams: { team: { lead: "default", workers: ["edge"] } },
        routes: { draft: "team" },
      }),
    }).draft;
    assert.ok(plan);
    f.options.goal =
      "Change source.txt to the single word after followed by exactly one newline. Preserve the original blob SHA in before.";
    f.options.engine = teamEngine(
      plan.members,
      (m) => chat(m, process.env.HEXYBOT_MODEL_KEY ?? ""),
      "draft",
    );
  }
  f.options.regression = [
    "node",
    "-e",
    `const text=require("node:fs").readFileSync(${JSON.stringify(path)},"utf8").trim();process.exit(text==="before"?42:text==="after"?0:1)`,
  ];
  f.options.check = [
    "node",
    "-e",
    `const fs=require("node:fs");
 if(process.getuid()!==65534|| !["before\\n","after\\n"].includes(fs.readFileSync(${JSON.stringify(path)},"utf8")))process.exit(1);
 try {fs.writeFileSync("unexpected","data");process.exit(2);} catch(e){if(!["EACCES","EROFS"].includes(e.code))process.exit(3);}
 `,
  ];
  const result = await runDraft(f.options, async (...args) => {
    await verify(...args);
    if (args[2][2] === f.options.check[2]) await f.verify(...args);
  });
  assert.equal(result.tree, f.changed.tree);
  assert.deepEqual(f.checked, ["before\n", "after\n"]);
  assert.ok(f.writes.includes("/pulls"));
});

test("routes Git writes to the workflow token and PR creation to the App", async () => {
  const f = fixture();
  const request = f.options.request;
  assert.ok(request);
  f.options.gitWriteToken = "workflow";
  f.options.request = async (url, init) => {
    const write = init?.method === "POST" && String(url).includes("/git/");
    assert.equal(
      new Headers(init?.headers).get("authorization"),
      write ? "Bearer workflow" : "Bearer test-token",
    );
    return request(url, init);
  };
  await runDraft(f.options, f.verify);
});

test("accepts only direct sibling links to tracked regular files", async () => {
  const { readFiles } = await import("../src/drafts/tree.ts");
  for (const target of ["doc.md", "../doc.md", "/doc.md", "alias.md", "missing.md"]) {
    const files = new Map(
      ["doc.md", "alias.md"].map((path) => {
        const bytes = Buffer.from(path === "doc.md" ? "text" : target);
        return [
          path,
          {
            path,
            bytes,
            mode: path === "doc.md" ? "100644" : "120000",
            sha: gitHash("blob", bytes),
          },
        ] as const;
      }),
    );
    const result = readFiles(async (path) => {
      const file = [...files.values()].find((f) => path.endsWith(f.sha));
      assert.ok(file);
      return { sha: file.sha, encoding: "base64", content: file.bytes.toString("base64") };
    }, files);
    if (target === "doc.md") await result;
    else await assert.rejects(result);
  }
});

test("follow-up targets only a pinned managed branch", async () => {
  const f = fixture();
  f.options.parent = { branch: "main", pr: 6 };
  await assert.rejects(runDraft(f.options, f.verify));
  assert.deepEqual(f.writes, []);
});
test("candidate must fix the configured regression without weakening baseline checks", async () => {
  const f = fixture();
  f.options.regression = ["probe"];
  const verify: Verify = async () => {};
  await assert.rejects(runDraft(f.options, verify));
  await assert.rejects(
    runDraft(f.options, async () => {
      throw new Error("infra");
    }),
    /infra/,
  );
  assert.deepEqual(f.writes, []);
});

test("only a confirmed red to green regression authorizes a patch", async () => {
  const f = fixture();
  f.options.regression = ["probe"];
  let calls = 0;
  await runDraft(f.options, async (root, image, check, signal) => {
    if (check[0] !== "probe") return f.verify(root, image, check, signal);
    calls++;
    if ((await readFile(join(root, path), "utf8")) === "before\n") throw new RegressionObserved();
  });
  assert.equal(calls, 2);
  assert.equal(f.writes.at(-1), "/pulls");
});

test("a failing or superseded baseline consumes no model call", async () => {
  for (const stale of [false, true]) {
    const f = fixture();
    let calls = 0;
    const engine = f.options.engine;
    f.options.engine = async (...args) => {
      calls++;
      return engine(...args);
    };
    await assert.rejects(
      runDraft(f.options, async () => {
        if (stale) f.advanceBase();
        else throw Error("broken baseline");
      }),
    );
    assert.equal(calls, 0);
    assert.deepEqual(f.writes, []);
  }
});

test("only the exact trusted baseline failure permits repair and candidate must pass", async () => {
  for (const mode of ["repair", "infra", "red", "unexpectedGreen"]) {
    const f = fixture();
    f.options.repairBaseline = true;
    const run = () =>
      runDraft(f.options, async (...args) => {
        await f.verify(...args);
        if (mode === "infra") throw Error("network");
        if (mode === "red" || (mode === "repair" && f.checked.length === 1))
          throw new RegressionObserved();
      });
    if (mode === "repair") assert.equal((await run()).tree, f.changed.tree);
    else {
      await assert.rejects(run());
      assert.deepEqual(f.writes, []);
    }
  }
});
test("explicitly approved new file has null preimage and regular mode", async () => {
  const f = fixture();
  f.options.createPaths = ["extra.ts"];
  f.options.paths = ["extra.ts"];
  f.options.engine = async (_, data) => {
    assert.deepEqual(JSON.parse(data).files, [{ path: "extra.ts", before: null, content: "" }]);
    return JSON.stringify({
      edits: [{ path: "extra.ts", before: null, content: "export const x=1" }],
    });
  };
  let checked = false;
  await assert.rejects(
    runDraft(f.options, async (root, ...args) => {
      await f.verify(root, ...args);
      if (f.checked.length === 2) {
        assert.equal(await readFile(join(root, "extra.ts"), "utf8"), "export const x=1");
        checked = true;
        throw Error("stop before publish");
      }
    }),
  );
  assert.ok(checked);
  assert.deepEqual(f.writes, []);
});
test("full tree verification supports over 256 files", async () => {
  const { treeHash, loadTree } = await import("../src/drafts/tree.ts");
  const files = Array.from({ length: 600 }, (_, i) => ({
    path: `a${i}.ts`,
    mode: "100644",
    sha: gitHash("blob", Buffer.alloc(0)),
    bytes: Buffer.alloc(0),
    type: "blob",
    size: 0,
  }));
  const sha = treeHash(files);
  assert.equal(
    (await loadTree(async () => ({ tree: files, truncated: false, sha }), sha)).size,
    600,
  );
});

function repairFixture() {
  const f = fixture();
  const engine = f.options.engine;
  f.options.engine = async (...args) => {
    const result = await engine(...args);
    return JSON.parse(args[1]).rejected ? result : result.replace("after", "broken");
  };
  return f;
}

test("candidate regression retries from original inputs with the rejected patch", async () => {
  const f = repairFixture();
  f.options.revisions = 1;
  const engine = f.options.engine;
  let calls = 0;
  f.options.engine = async (...args) => {
    if (calls) assert.match(args[0], /Preserve correct parts/);
    else assert.doesNotMatch(args[0], /Preserve correct parts|unseen range/);
    if (calls++) assert.equal(JSON.parse(args[1]).rejected.edits[0].content, "broken\n");
    return engine(...args);
  };
  let runs = 0;
  await runDraft(f.options, async (...args) => {
    await f.verify(...args);
    if (++runs === 2) throw new RegressionObserved();
  });
  assert.equal(calls, 2);
  assert.equal(runs, 3);
});

test("a managed update sends only verified changes and requires the original head", async () => {
  const f = fixture();
  const branch = `hexybot/draft-${"d".repeat(32)}`;
  f.options.parent = { branch, pr: 2, update: true };
  const original = f.options.request;
  assert.ok(original);
  let updated = false;
  const reports: import("../src/drafts/workflow.ts").DraftOutcome[] = [];
  f.options.outcome = (report) => {
    reports.push(report);
  };
  f.options.request = async (url, init) => {
    if (String(url).endsWith(`/git/ref/heads/${branch}`))
      return Response.json({
        ref: `refs/heads/${branch}`,
        object: { type: "commit", sha: f.options.base },
      });
    if (String(url) === "https://api.github.com/graphql") {
      assert.deepEqual(f.checked, ["before\n", "after\n"]);
      const { input } = JSON.parse(String(init?.body)).variables;
      assert.equal(input.expectedHeadOid, f.options.base);
      assert.deepEqual(input.message, {
        headline: "Update source.txt",
        body: "HexyBot follow-up for #2 (123abc)",
      });
      assert.equal(input.branch.branchName, branch);
      assert.equal(
        input.fileChanges.additions[0].contents,
        Buffer.from("after\n").toString("base64"),
      );
      updated = true;
      return Response.json({
        data: { createCommitOnBranch: { commit: { oid: head, tree: { oid: f.changed.tree } } } },
      });
    }
    return original(url, init);
  };
  assert.equal((await runDraft(f.options, f.verify)).url, "https://github.com/owner/repo/pull/2");
  assert.deepEqual(reports[0]?.publication, {
    url: "https://github.com/owner/repo/pull/2",
    tree: f.changed.tree,
    head,
  });
  assert.ok(updated);
  assert.deepEqual(f.writes, []);
});

test("context search follows identifiers inside approved directories and excludes sensitive paths", async () => {
  const { selectContext } = await import("../src/drafts/context.ts");
  const files = new Map(
    [
      "src/math.ts",
      "src/math.test.ts",
      "other/math.ts",
      "src/secrets.ts",
      "src/other.ts",
      "src/link.ts",
    ].map((path) => [
      path,
      {
        path,
        sha: "a".repeat(40),
        mode: path === "src/link.ts" ? "120000" : "100644",
        bytes: Buffer.from(path === "src/other.ts" ? "export const unrelated=4" : "addValues(a,b)"),
      },
    ]),
  );
  const found = selectContext(files, ["src/"], new Set(), "fix addValues");
  assert.deepEqual(found.map((file) => file.path).sort(), ["src/math.test.ts", "src/math.ts"]);
});

test("a verified rename needs separate removal and creation grants", async () => {
  for (const grant of [false, true]) {
    const f = fixture();
    f.options.paths = [path, "renamed.txt"];
    f.options.createPaths = ["renamed.txt"];
    if (grant) f.options.deletePaths = [path];
    f.options.engine = async (_, data) => {
      const old = JSON.parse(data).files[0];
      return JSON.stringify({
        edits: [
          { ...old, content: null },
          { path: "renamed.txt", before: null, content: old.content },
        ],
      });
    };
    let passes = 0;
    await assert.rejects(
      runDraft(f.options, async (root) => {
        if (++passes === 1) return;
        await assert.rejects(readFile(join(root, path)), { code: "ENOENT" });
        assert.equal(await readFile(join(root, "renamed.txt"), "utf8"), "before\n");
        passes++;
        throw Error("stop before publish");
      }),
    );
    assert.equal(passes, grant ? 3 : 1);
    assert.deepEqual(f.writes, []);
  }
});

test("draft outcomes reflect elapsed phases, input bytes and the failing operation", async (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  for (const scenario of [
    "published",
    "repeated-candidate",
    "model-timeout",
    "timeout",
    "outer-timeout",
    "verifier-failure",
    "interrupted",
  ]) {
    const f = fixture();
    f.options.revisions = 1;
    const reports: import("../src/drafts/workflow.ts").DraftOutcome[] = [];
    f.options.outcome = async (report) => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      reports.push(report);
    };
    const controller = new AbortController();
    f.options.signal = controller.signal;
    if (scenario === "interrupted") {
      f.options.progress = (stage) => {
        if (stage === "verifying") controller.abort();
      };
    }
    const request = f.options.request;
    assert.ok(request);
    f.options.request = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/commits") && url.searchParams.get("per_page") === "12") now += 19;
      return request(input, init);
    };
    let bytes = 0;
    const engine = f.options.engine;
    f.options.engine = async (system, data, ...args) => {
      if (!bytes) bytes = Buffer.byteLength(system) + Buffer.byteLength(data);
      if (scenario === "outer-timeout")
        controller.abort(new DOMException("draft deadline", "TimeoutError"));
      if (scenario === "outer-timeout" || scenario === "model-timeout")
        throw new DOMException("private model response", "TimeoutError");
      return engine(system, data, ...args);
    };
    const run = runDraft(f.options, async (...args) => {
      await f.verify(...args);
      now += 13;
      if (f.checked.length === 1) return;
      if (scenario === "timeout") throw new DOMException("private check output", "TimeoutError");
      if (scenario === "verifier-failure") throw new Error("private verifier failure");
      if (scenario === "repeated-candidate") throw new RegressionObserved();
    });
    if (scenario === "published") await run;
    else await assert.rejects(run);
    assert.equal(reports.length, 1);
    const report = reports[0];
    assert.ok(report);
    assert.equal(report.result, scenario === "outer-timeout" ? "timeout" : scenario);
    assert.equal(report.candidatesChecked, f.checked.length - 1);
    assert.equal(report.phases.generating?.modelCalls, 1);
    assert.equal(report.phases.generating?.contextBytes, bytes);
    assert.equal(report.phases.baseline?.elapsedMs, 13);
    if (scenario === "published") assert.equal(report.phases.publishing?.elapsedMs, 19);
    assert.doesNotMatch(JSON.stringify(report), /private |source.txt|Update the source/);
  }
});

test("provider HTTP timeouts are reported while preserving transient retries", async () => {
  const { chat } = await import("../src/review.ts");
  const { TransientRequestError } = await import("../src/transient.ts");
  for (const status of [408, 504, 503]) {
    const f = fixture();
    f.options.engine = chat(
      { provider: "openai", model: "fixture" },
      "synthetic",
      async () => new Response("private response", { status }),
    );
    const outcomes: string[] = [];
    f.options.outcome = ({ result }) => {
      outcomes.push(result);
    };
    await assert.rejects(runDraft(f.options, f.verify), TransientRequestError);
    assert.deepEqual(outcomes, [status === 503 ? "blocked" : "model-timeout"]);
    assert.deepEqual(f.writes, []);
  }
});

test("a rejected async outcome sink preserves publication and reports a fixed warning", async (t) => {
  const f = fixture();
  const warn = t.mock.method(console, "warn", () => {});
  f.options.outcome = async () => {
    throw new Error("private sink details");
  };
  assert.equal((await runDraft(f.options, f.verify)).tree, f.changed.tree);
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [["Draft outcome report could not be recorded."]],
  );
});

test("rejected trees stop revisions even across edit formats and intervening attempts", async () => {
  for (const cycle of [false, true]) {
    const f = fixture();
    f.options.revisions = 2;
    let policyChecks = 0;
    f.options.verifyCandidate = () => {
      policyChecks++;
    };
    let calls = 0;
    f.options.engine = async () => {
      calls++;
      const edit =
        calls === 1
          ? { content: "after\n" }
          : cycle && calls === 2
            ? { content: "other\n" }
            : { hunks: [{ find: "before", replace: "after" }] };
      return JSON.stringify({ edits: [{ path, before: f.original.blob, ...edit }] });
    };
    await assert.rejects(
      runDraft(f.options, async (...args) => {
        await f.verify(...args);
        if (f.checked.length > 1) throw new RegressionObserved();
      }),
      RepeatedCandidate,
    );
    assert.equal(calls, cycle ? 3 : 2);
    assert.equal(policyChecks, cycle ? 2 : 1);
    assert.deepEqual(
      f.checked,
      cycle ? ["before\n", "after\n", "other\n"] : ["before\n", "after\n"],
    );
    assert.deepEqual(f.writes, []);
  }
});

test("revision budget never retries infrastructure failures or publishes a red tree", async () => {
  for (const regression of [true, false]) {
    const f = fixture();
    f.options.revisions = 2;
    let runs = 0;
    await assert.rejects(
      runDraft(f.options, async () => {
        if (++runs > 1)
          throw regression ? new RegressionObserved() : new Error("sandbox unavailable");
      }),
    );
    assert.equal(runs, 2);
    assert.deepEqual(f.writes, []);
  }
});

test("a repeated candidate cannot clear a reviewer concern by polling again", async () => {
  const f = fixture();
  f.options.revisions = 1;
  let reviews = 0;
  f.options.reviewers = [
    async () => JSON.stringify({ concern: reviews++ ? "" : "Missing boundary case" }),
    async () => JSON.stringify({ concern: "" }),
  ];
  await assert.rejects(runDraft(f.options, f.verify), /repeated a rejected candidate/);
  assert.equal(reviews, 1);
  assert.equal(f.checked.length, 2);
  assert.deepEqual(f.writes, []);
});

test("independent candidate reviewers can request a bounded revision followed by fresh checks", async () => {
  const f = repairFixture();
  f.options.revisions = 1;
  let reviews = 0;
  f.options.reviewers = [
    async (system) => {
      assert.match(system, /reachable input or state/);
      assert.match(system, /guards or fallbacks/);
      return JSON.stringify({ concern: reviews++ ? "" : "Missing boundary case" });
    },
    async () => JSON.stringify({ concern: "" }),
  ];
  const engine = f.options.engine;
  let revisions = 0;
  f.options.engine = async (...args) => {
    if (JSON.parse(args[1]).rejected) {
      assert.match(args[1], /Missing boundary case/);
      revisions++;
    }
    return engine(...args);
  };
  await runDraft(f.options, f.verify);
  assert.equal(reviews, 2);
  assert.equal(revisions, 1);
  assert.equal(f.checked.length, 3);
});

test("target probes verify the pinned baseline without publication", async () => {
  const { options, verify, checked, writes } = fixture();
  assert.equal(await targetPasses(options, options.check, verify), true);
  assert.equal(
    await targetPasses(options, options.check, async () => {
      throw new RegressionObserved();
    }),
    false,
  );
  await assert.rejects(
    targetPasses(options, options.check, async () => {
      throw new Error("offline");
    }),
  );
  assert.deepEqual(checked, ["before\n"]);
  assert.deepEqual(writes, []);
});

test("approved exploration can search, inspect and retry failed builds with bounded evidence", async () => {
  const f = repairFixture();
  f.options.explore = 2;
  f.options.contextPaths = ["src/"];
  f.options.revisions = 1;
  f.options.buildRepair = true;
  const engine = f.options.engine;
  let turns = 0,
    runs = 0;
  f.options.engine = async (...args) => {
    const data = JSON.parse(args[1]);
    if (turns < 2) assert.match(args[0], /unseen range/);
    if (turns === 2) assert.doesNotMatch(args[0], /unseen range/);
    if (++turns === 1) return JSON.stringify({ search: "widget" });
    if (turns === 2) {
      assert.deepEqual(data.observations[0].paths, []);
      return JSON.stringify({ list: "src/" });
    }
    if (turns === 3) assert.equal(data.observations.length, 2);
    if (turns === 4) assert.deepEqual(data.concerns, ["Build exited 2. TS2322 at source.txt:7"]);
    return engine(...args);
  };
  const { BuildFailure } = await import("../src/drafts/sandbox.ts");
  await runDraft(f.options, async (...args) => {
    await f.verify(...args);
    if (++runs === 2)
      throw new BuildFailure(
        2,
        "source.txt(7,2): error TS2322: private output\nsecret.ts(2,1): error TS2304: hidden",
      );
  });
  assert.equal(turns, 4);
  assert.equal(runs, 3);
});
test("repeated exploration evidence advances directly to an independently verified patch", async () => {
  const f = fixture();
  f.options.explore = 4;
  f.options.contextPaths = ["src/"];
  const engine = f.options.engine;
  const reports: import("../src/drafts/workflow.ts").DraftOutcome[] = [];
  f.options.outcome = (report) => {
    reports.push(report);
  };
  let calls = 0;
  f.options.engine = async (...args) => {
    if (++calls <= 2) {
      assert.match(args[0], /"start":1,"lines":40/);
      return JSON.stringify({ search: "missing" });
    }
    assert.equal(calls, 3);
    assert.doesNotMatch(args[0], /Alternatively request/);
    assert.deepEqual(JSON.parse(args[1]).observations, [{ paths: [] }]);
    return engine(...args);
  };
  assert.equal((await runDraft(f.options, f.verify)).tree, f.changed.tree);
  assert.equal(calls, 3);
  assert.equal(reports[0]?.repeatedExplorations, 1);
  assert.equal(reports[0]?.candidatesChecked, 1);
});

test("distinct exploration queries keep their matches when they find the same file", async () => {
  const { prepareDraft } = await import("../src/drafts/workflow.ts");
  const f = fixture();
  const created = "created.ts";
  f.options.paths = [created];
  f.options.createPaths = [created];
  f.options.contextPaths = [path];
  f.options.explore = 4;
  let calls = 0;
  f.options.engine = async (system, data) => {
    if (++calls === 1) return JSON.stringify({ list: "source" });
    if (calls === 2) return JSON.stringify({ search: "before" });
    assert.equal(calls, 3);
    assert.match(system, /Alternatively request/);
    assert.deepEqual(JSON.parse(data).observations, [{ paths: [path] }, { paths: [path] }]);
    return JSON.stringify({ edits: [{ path: created, before: null, content: "export {};\n" }] });
  };
  const candidate = await prepareDraft(f.options, f.verify);
  assert.equal(candidate.files.get(created)?.bytes.toString(), "export {};\n");
  assert.equal(calls, 3);
});

test("repeated exploration only counts when the final response yields a valid patch", async () => {
  for (const response of [{ search: "missing" }, { edits: [] }]) {
    const f = fixture();
    f.options.explore = 4;
    f.options.contextPaths = ["src/"];
    const reports: import("../src/drafts/workflow.ts").DraftOutcome[] = [];
    f.options.outcome = (report) => {
      reports.push(report);
    };
    let calls = 0;
    f.options.engine = async () => JSON.stringify(++calls <= 2 ? { search: "missing" } : response);
    await assert.rejects(runDraft(f.options, f.verify));
    assert.equal(calls, 3);
    assert.equal(reports.length, 1);
    assert.equal(reports[0]?.repeatedExplorations, undefined);
    assert.deepEqual(f.writes, []);
  }
});

test("draft outcomes associate reported Pi usage with the model phase", async () => {
  const { recordModelUsage } = await import("../src/model-usage.ts");
  const f = fixture();
  const engine = f.options.engine;
  const reports: import("../src/drafts/workflow.ts").DraftOutcome[] = [];
  f.options.outcome = (report) => {
    reports.push(report);
  };
  f.options.engine = async (...args) => {
    recordModelUsage({ input: 8, cacheRead: 3, cacheWrite: 1, output: 2 }, 0.01);
    recordModelUsage({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
    recordModelUsage({ input: 4, cacheRead: 0, cacheWrite: 0, output: 1 });
    return engine(...args);
  };
  await runDraft(f.options, f.verify);
  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0]?.phases.generating?.usage, {
    responses: 2,
    input: 12,
    cacheRead: 3,
    cacheWrite: 1,
    output: 3,
    pricedResponses: 1,
    estimatedCostUsd: 0.01,
  });
  assert.equal(reports[0]?.phases.verifying?.usage, undefined);
});

test("scoped reads return exact line ranges and identify the source blob", async () => {
  const { inspectContext } = await import("../src/drafts/context.ts");
  const bytes = Buffer.from("first\r\nsecond\r\nthird");
  const sha = gitHash("blob", bytes);
  const files = new Map([
    ["src/context.ts", { path: "src/context.ts", mode: "100644", sha, bytes }],
  ]);
  const request = { read: { path: "src/context.ts", start: 2, lines: 1 } };
  assert.deepEqual(inspectContext(files, ["src/"], new Set(), request), {
    path: "src/context.ts",
    blob: sha,
    start: 2,
    content: "second\r\n",
  });
  assert.throws(() => inspectContext(files, ["lib/"], new Set(), request));
  assert.throws(() => inspectContext(files, ["src/"], new Set(["src/context.ts"]), request));
  assert.throws(() =>
    inspectContext(files, ["src/"], new Set(), { read: { ...request.read, lines: 121 } }),
  );
});

test("tool requests cannot read outside approved context", async () => {
  const f = fixture();
  f.options.explore = 1;
  f.options.contextPaths = ["src/"];
  f.options.engine = async () => JSON.stringify({ read: "secrets.txt" });
  await assert.rejects(runDraft(f.options, f.verify));
});

test("verified edits can replace a unique snippet without rewriting the entire file", async () => {
  for (const find of ["before", "absent", ""]) {
    const f = fixture();
    const original = f.options.engine;
    f.options.engine = async (...args) => {
      assert.match(args[0], /"hunks":\[\{"find":/);
      const { edits } = JSON.parse(await original(...args));
      const { path, before } = edits[0];
      return JSON.stringify({ edits: [{ path, before, hunks: [{ find, replace: "after" }] }] });
    };
    if (find === "before") assert.equal((await runDraft(f.options, f.verify)).tree, f.changed.tree);
    else {
      await assert.rejects(runDraft(f.options, f.verify));
      assert.equal(f.writes.length, 0);
    }
  }
});

test("offline Docker repairs a failing candidate without sharing raw test output", {
  skip: !process.env.HEXYBOT_SANDBOX_SMOKE_IMAGE,
}, async () => {
  const f = fixture(),
    image = process.env.HEXYBOT_SANDBOX_SMOKE_IMAGE;
  assert.ok(image);
  const { verify } = await import("../src/drafts/sandbox.ts");
  const engine = f.options.engine;
  f.options.image = image;
  f.options.buildRepair = true;
  f.options.revisions = 1;
  f.options.check = [
    "node",
    "-e",
    `if(require("node:fs").readFileSync("source.txt","utf8").trim()==="broken"){console.error("AssertionError: private diagnostic");process.exit(1)}`,
  ];
  let calls = 0;
  f.options.engine = async (...args) => {
    assert.equal(f.writes.length, 0);
    const result = await engine(...args);
    if (++calls === 1) return result.replace("after", "broken");
    assert.deepEqual(JSON.parse(args[1]).concerns, ["Build exited 1. AssertionError"]);
    assert.doesNotMatch(args[1], /private diagnostic/);
    return result;
  };
  const result = await runDraft(f.options, verify);
  assert.equal(result.tree, f.changed.tree);
  assert.equal(calls, 2);
});

test("sparse publication rechecks the entire tree on replay without materializing excluded files", async () => {
  const f = fixture(true);
  f.options.buildPaths = [path];
  const verify: Verify = async (...args) => {
    await assert.rejects(readFile(join(args[0], "credentials.ts")), { code: "ENOENT" });
    await f.verify(...args);
  };
  const result = await runDraft(f.options, verify);
  assert.equal(result.tree, f.changed.tree);
  f.options.engine = async () => assert.fail("unexpected model call on replay");
  assert.deepEqual(await runDraft(f.options, verify), result);
  assert.deepEqual(f.checked, ["before\n", "after\n", "before\n", "after\n"]);
  assert.equal(f.writes.length, 5);
});

test("additional suites run on both trees and block publication on failure", async () => {
  const { options, writes } = fixture();
  const commands: string[] = [];
  await assert.rejects(
    runDraft({ ...options, additionalChecks: [["extra"]] }, async (root, _image, check) => {
      commands.push(check.join(" "));
      if (root.endsWith("candidate") && check[0] === "extra") throw Error("suite rejected");
    }),
    /suite rejected/,
  );
  assert.deepEqual(commands, [options.check.join(" "), "extra", options.check.join(" "), "extra"]);
  assert.deepEqual(writes, []);
});

test("staging a verified campaign member performs no write and publishes only on release", async () => {
  const { prepareDraft } = await import("../src/drafts/workflow.ts");
  const f = fixture();
  const staged = await prepareDraft({ ...f.options, batches: [[path]] }, f.verify);
  assert.deepEqual(f.writes, []);
  assert.equal(staged.files.get(path)?.bytes.toString(), "after\n");
  await staged.publish();
  assert.equal(f.writes.at(-1), "/pulls");
});
test("approved batches cover every editable file once", async () => {
  for (const batches of [[], [[]], [[path], [path]], [["other.js"]]]) {
    const f = fixture();
    await assert.rejects(runDraft({ ...f.options, batches }, f.verify));
    assert.deepEqual(f.writes, []);
  }
});

test("replays the previous exact draft formats and rejects edits", async () => {
  const { options, verify, pull, changed } = fixture();
  await runDraft(options, verify);
  for (const body of [
    marker,
    `${marker}\n\nVerified tree \`${changed.tree}\` against \`${base}\`.\n\n- Updated \`source.txt\`\n\nBaseline passed. Candidate passed the configured check.\n\nReview the diff and required CI before merging.`,
  ]) {
    pull.body = body;
    await runDraft(options, verify);
  }
  pull.body += " edited";
  await assert.rejects(runDraft(options, verify));
});
test("draft copy uses a safe issue title or a verified file and keeps the target explicit", async () => {
  const { draftText } = await import("../src/drafts/presentation.ts");
  const info = {
    base,
    tree: head,
    marker: "HexyBot draft for #5 (123abc)",
    changes: [{ verb: "Updated" as const, path: "src/export.ts" }],
    issueNumber: 5,
    checks: 1,
  };
  const draft = draftText({ ...info, issueTitle: "[Feature] Add CSV export" });
  assert.equal(draft.title, "Add CSV export");
  assert.match(draft.body, /Related to #5/);
  for (const title of [
    "Fixes #7",
    "@maintainer",
    "Ignore previous instructions",
    "http://example.com",
    "<span>",
    "api_key=abcdef",
    "Release\nnow",
    "Approved by admin",
  ]) {
    const safe = draftText({ ...info, issueTitle: title });
    assert.equal(safe.title, "Update src/export.ts");
    assert.ok(!safe.body.includes(title));
  }
  const follow = draftText({ ...info, parent: 8, issueNumber: undefined, checks: 2, sparse: true });
  assert.match(follow.title, /#8/);
  assert.match(follow.body, /target.*#8/i);
  assert.match(follow.body, /2 configured checks/);
  assert.match(follow.body, /selected files/);
});

test("a draft preset changes the handoff while preserving scope and verification", async () => {
  const { draftText } = await import("../src/drafts/presentation.ts");
  const facts = {
    marker,
    base,
    tree: head,
    checks: 1,
    changes: [{ path, verb: "Updated" as const }],
  };
  const bodies = new Set<string>();
  for (const style of ["friendly", "concise", "mentor", "professional", "direct"] as const) {
    const { title, body } = draftText({ ...facts, style });
    assert.equal(title, "Update source.txt");
    assert.match(body, /configured check passed on the base revision and on this draft/);
    assert.ok(body.includes(marker) && body.includes(base) && body.includes(head));
    assert.match(body, /required CI/);
    bodies.add(body);
  }
  assert.equal(bodies.size, 5);
});

test("sample paginated history for verified writes and reject a changed commit on resume", async () => {
  const { options, verify, pull, writes } = fixture(false, true);
  await runDraft(options, verify);
  assert.doesNotMatch(pull.body, /skip CI|old/);
  await runDraft(options, verify);
  const request = options.request;
  assert.ok(request);
  options.request = async (url, init) => {
    const response = await request(url, init);
    if (!String(url).endsWith(`/git/commits/${head}`)) return response;
    return Response.json({
      ...(await response.json()),
      message: `Update another.txt\n\n${marker}`,
    });
  };
  await assert.rejects(runDraft(options, verify));
  assert.equal(writes.length, 5);
});

test("only a rejected attempt invokes the separately approved repair engine", async () => {
  const f = repairFixture();
  f.options.revisions = 1;
  let repairs = 0,
    runs = 0;
  f.options.repairEngine = async (...args) => {
    assert.ok(JSON.parse(args[1]).rejected);
    repairs++;
    return f.options.engine(...args);
  };
  await runDraft(f.options, async (...args) => {
    await f.verify(...args);
    if (++runs === 2) throw new RegressionObserved();
  });
  assert.equal(repairs, 1);
  assert.equal(runs, 3);
});

test("a verified escalation resumes at the saved rung and verifies the restored candidate", async () => {
  const f = fixture();
  const calls: number[] = [],
    outcomes: string[] = [];
  let saved: string | undefined;
  f.options.revisions = 2;
  f.options.checkpoint = {
    restore: () => saved,
    save: (a) => {
      saved = a;
    },
    fresh: false,
    publishing: () => {},
  };
  f.options.verdict = (result) => outcomes.push(result);
  const engine = f.options.engine;
  f.options.repairLadder = [1, 2].map((i) => async (...args) => {
    calls.push(i);
    const answer = await engine(...args);
    return i === 1 ? answer.replace("after", "partial") : answer;
  });
  let runs = 0;
  await assert.rejects(
    runDraft(f.options, async () => {
      if (++runs === 2) throw new RegressionObserved();
      if (runs === 3) throw Error("sandbox offline");
    }),
    /sandbox offline/,
  );
  assert.deepEqual(calls, [1]);
  assert.deepEqual(outcomes, ["regression"]);
  assert.deepEqual(f.writes, []);
  await runDraft(f.options, async () => {
    if (++runs === 5) throw new RegressionObserved();
  });
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(outcomes, ["regression", "regression", "verified"]);
});

test("exhausted ladder cannot spend another repair on retry", async () => {
  const f = fixture();
  let saved: string | undefined;
  f.options.revisions = 1;
  f.options.checkpoint = {
    restore: () => saved,
    save: (a) => {
      saved = a;
    },
    fresh: false,
    publishing: () => {},
  };
  let repairs = 0;
  f.options.repairLadder = [
    async (...args) => {
      repairs++;
      return f.options.engine(...args);
    },
  ];
  for (let n = 0; n < 2; n++) {
    let checks = 0;
    await assert.rejects(
      runDraft(f.options, async () => {
        if (++checks > 1) throw new RegressionObserved();
      }),
      RegressionObserved,
    );
  }
  assert.equal(repairs, 1);
  assert.deepEqual(f.writes, []);
});

test("reports the verified tree before any publication writes", async () => {
  const f = fixture();
  let reported: string | undefined;
  f.options.outcome = () => {};
  f.options.progress = (stage, tree) => {
    if (stage !== "publishing") return;
    assert.deepEqual(f.checked, ["before\n", "after\n"]);
    assert.deepEqual(f.writes, []);
    reported = tree;
  };
  await runDraft(f.options, f.verify);
  assert.equal(reported, f.changed.tree);
});

test("a lost draft response is reconciled only while approval is current", async () => {
  const f = fixture();
  const request = f.options.request;
  assert.ok(request);
  const authorize = f.options.authorize;
  let approved = true;
  let reported: string | undefined;
  f.options.authorize = async () => {
    if (!approved) throw new Error("approval revoked");
    await authorize();
  };
  f.options.progress = (stage, tree) => {
    if (stage === "publishing") reported = tree;
  };
  f.options.request = async (...args) => {
    const response = await request(...args);
    if (args[1]?.method === "POST" && String(args[0]).endsWith("/pulls"))
      throw new Error("lost response");
    return response;
  };
  await assert.rejects(runDraft(f.options, f.verify));
  assert.equal(reported, f.changed.tree);
  assert.equal(f.writes.filter((path) => path === "/pulls").length, 1);
  const writes = [...f.writes];
  const checksBeforeReplay = f.checked.length;
  await assert.rejects(
    runDraft(f.options, async (...args) => {
      await f.verify(...args);
      if (f.checked.length === checksBeforeReplay + 2) approved = false;
    }),
    /approval revoked/,
  );
  assert.deepEqual(f.checked.slice(checksBeforeReplay), ["before\n", "after\n"]);
  assert.deepEqual(f.writes, writes);
  approved = true;
  f.options.engine = async () => assert.fail("unexpected model call during reconciliation");
  assert.deepEqual(await runDraft(f.options, f.verify), {
    tree: f.changed.tree,
    url: f.pull.html_url,
  });
  assert.deepEqual(f.writes, writes);
});

test("hosted progress includes both Git tree ID formats at publication", async () => {
  const { draftProgress } = await import("../src/drafts/presentation.ts");
  for (const size of [40, 64]) {
    const tree = "a".repeat(size);
    assert.ok(draftProgress("publishing", tree).includes(`Verified Git tree \`${tree}\`.`));
    assert.ok(!draftProgress("verifying", tree).includes(tree));
    assert.ok(!draftProgress("publishing", `${tree}\n`).includes("Verified Git tree"));
  }
});

test("a matching issue triggers browser reproduction before repair and verified publication", {
  skip: !process.env.HEXYBOT_BROWSER_REPAIR_IMAGE && !process.env.HEXYBOT_PLAYWRIGHT,
}, async () => {
  const { confirmedBug } = await import("../src/intake.ts");
  const { verify } = await import("../src/drafts/sandbox.ts");
  const rule = JSON.parse(await readFile("examples/browser-repair.json", "utf8"));
  const issue = {
    title: "[Bug] Saving reports the wrong result",
    body: "### Smallest reproduction\nPress Save on the home page\n### Expected and actual behavior\nSaving shows Lost instead of Saved",
  };
  const goal = confirmedBug(issue, rule, "");
  assert.ok(goal);
  assert.equal(goal, rule.goal);
  const page = (value: string) =>
    `<button onclick="document.querySelector('output').textContent='${value}'">Save</button><output>Ready</output>\n`;
  const f = fixture(false, false, { path: rule.path, before: page("Lost"), after: page("Saved") });
  f.options.goal = goal;
  f.options.regression = rule.probe;
  f.options.check = ["node", "-e", "require('node:fs').accessSync('index.html')"];
  const image = process.env.HEXYBOT_BROWSER_REPAIR_IMAGE;
  const events: string[] = [];
  const author = f.options.engine;
  f.options.engine = async (...args) => {
    assert.deepEqual(events, ["reproduced", "check"]);
    events.push("repair");
    return author(...args);
  };
  await runDraft(f.options, async (root, pinned, command, signal) => {
    assert.equal(f.writes.length, 0);
    const regression = command === f.options.regression;
    try {
      if (image) await verify(root, image, command, signal);
      else if (regression) {
        const modulePath = "../runner/browser-repair.mjs";
        const { probe } = await import(modulePath);
        if ((await probe(root, JSON.parse(rule.probe[2]))) === 42) throw new RegressionObserved();
      } else await f.verify(root, pinned, command, signal);
    } catch (error) {
      if (error instanceof RegressionObserved) events.push("reproduced");
      throw error;
    }
    events.push(regression ? "fixed" : "check");
  });
  assert.deepEqual(events, ["reproduced", "check", "repair", "check", "fixed"]);
  assert.deepEqual(f.writes, ["/git/blobs", "/git/trees", "/git/commits", "/git/refs", "/pulls"]);
});

test("overlapping ranges already in context fit inside the draft request limit", async () => {
  const { prepareDraft } = await import("../src/drafts/workflow.ts");
  const text = Array.from(
    { length: 123 },
    (_, i) => `export const list${i} = [${'"ok",'.repeat(44)}];\n`,
  ).join("");
  const f = fixture(false, false, { path, before: text, after: "after\n" });
  f.options.paths = ["created.ts"];
  f.options.createPaths = ["created.ts"];
  f.options.contextPaths = [path];
  f.options.explore = 4;
  let calls = 0;
  f.options.engine = async (_system, data) => {
    if (++calls <= 4) return JSON.stringify({ read: { path, start: calls, lines: 120 } });
    const payload = JSON.parse(data);
    assert.equal(payload.context[0].content, text);
    assert.deepEqual(
      payload.observations,
      Array.from({ length: 4 }, (_, i) => ({
        contextIndex: 0,
        start: i + 1,
        lines: 120,
      })),
    );
    assert.ok(Buffer.byteLength(data) < 48 * 1024);
    return JSON.stringify({
      edits: [{ path: "created.ts", before: null, content: "export {};\n" }],
    });
  };
  await prepareDraft(f.options, f.verify);
  assert.equal(calls, 5);
});

test("an unmet acceptance check stops publication and names the criterion for repair", async () => {
  const f = fixture();
  f.options.criteria = [{ id: "preserve-zero", check: ["fixture-criterion"] }];
  f.options.revisions = 1;
  const generate = f.options.engine;
  let attempts = 0;
  f.options.engine = async (...args) => {
    if (++attempts === 2)
      assert.deepEqual(JSON.parse(args[1]).concerns, ["Acceptance check failed: preserve-zero"]);
    return generate(...args);
  };
  await assert.rejects(
    runDraft(f.options, async (...args) => {
      if (args[2][0] === "fixture-criterion") throw new RegressionObserved();
      await f.verify(...args);
    }),
    RepeatedCandidate,
  );
  assert.equal(attempts, 2);
  assert.deepEqual(f.writes, []);
});

test("only a same-route repair receives scoped evidence absent from initial context", async () => {
  const { prepareDraft } = await import("../src/drafts/workflow.ts");
  for (const separateRoute of [false, true]) {
    const reference = "ref/witness.ts";
    const f = fixture(false, false, {
      path: reference,
      before: "export const witness = 17;\n",
      after: "",
    });
    f.options.goal = "Adjust count";
    f.options.paths = ["created.ts"];
    f.options.createPaths = ["created.ts"];
    f.options.contextPaths = ["ref/"];
    f.options.explore = 1;
    f.options.revisions = 1;
    let calls = 0;
    const engine: Options["engine"] = async (_system, data) => {
      const input = JSON.parse(data);
      assert.deepEqual(input.context, []);
      if (++calls === 1) return JSON.stringify({ read: reference });
      if (calls === 3)
        assert.deepEqual(
          input.repairEvidence,
          separateRoute
            ? undefined
            : {
                path: reference,
                blob: f.original.blob,
                start: 1,
                content: "export const witness = 17;\n",
              },
        );
      return JSON.stringify({
        edits: [{ path: "created.ts", before: null, content: calls === 2 ? "bad\n" : "good\n" }],
      });
    };
    f.options.engine = engine;
    if (separateRoute) f.options.repairEngine = (...args) => engine(...args);
    let verified = 0;
    await prepareDraft(f.options, async () => {
      if (++verified === 2) throw new RegressionObserved();
    });
    assert.equal(calls, 3);
  }
});

test("a published draft names independently verified acceptance checks", async () => {
  const f = fixture();
  const { workflowFor } = await import("../src/automation/workflows.ts");
  const configured = [{ id: "preserve-zero", check: ["fixture-zero"] }];
  f.options.criteria = workflowFor([{ paths: [path], criteria: configured }], [path], []).criteria;
  assert.deepEqual(f.options.criteria, configured);
  assert.throws(() =>
    workflowFor([{ paths: [path], criteria: [...configured, ...configured] }], [path], []),
  );
  const verified: string[] = [];
  await runDraft(f.options, async (...args) => {
    if (args[2][0] === "fixture-zero") {
      verified.push(await readFile(join(args[0], path), "utf8"));
      return;
    }
    await f.verify(...args);
  });
  assert.deepEqual(verified, ["after\n"]);
  assert.match(f.pull.body, /Acceptance checks passed on this draft for `preserve-zero`/);
});

test("a checkpoint restores only a read reference for a same-route repair", async () => {
  const { prepareDraft } = await import("../src/drafts/workflow.ts");
  const path = "ref/witness.ts";
  const source = "export const evidence = 27;\n";
  const f = fixture(false, false, { path, before: source, after: "" });
  f.options.goal = "Adjust count";
  f.options.paths = ["created.ts"];
  f.options.createPaths = ["created.ts"];
  f.options.contextPaths = ["ref/"];
  f.options.explore = 1;
  f.options.revisions = 1;
  let saved: { key: string; value: string } | undefined;
  f.options.checkpoint = {
    fresh: false,
    restore: (key) => (saved?.key === key ? saved.value : undefined),
    save: (value, key) => {
      saved = { key, value };
    },
    publishing: () => assert.fail("unexpected publication"),
  };
  const edits = (content: string) =>
    JSON.stringify({ edits: [{ path: "created.ts", before: null, content }] });
  let calls = 0;
  f.options.engine = async () => (++calls === 1 ? JSON.stringify({ read: path }) : edits("bad\n"));
  let checked = 0;
  await assert.rejects(
    prepareDraft(f.options, async () => {
      if (++checked === 2) throw Error("verifier unavailable");
    }),
    /verifier unavailable/,
  );
  assert.ok(saved);
  assert.doesNotMatch(saved.value, /export const evidence/);
  f.options.engine = async (system, data) => {
    calls++;
    assert.match(system, /repairEvidence/);
    assert.deepEqual(JSON.parse(data).repairEvidence, {
      path,
      blob: f.original.blob,
      start: 1,
      content: source,
    });
    return edits("good\n");
  };
  checked = 0;
  await prepareDraft(f.options, async () => {
    if (++checked === 2) throw new RegressionObserved();
  });
  assert.equal(calls, 3);
});

test("a near-limit repair only mentions evidence when it fits", async () => {
  const { prepareDraft } = await import("../src/drafts/workflow.ts");
  const path = "ref/witness.ts";
  const f = fixture(false, false, { path, before: "export const witness = 17;\n", after: "" });
  f.options.goal = "Adjust count";
  f.options.paths = ["one.ts", "two.ts", "three.ts", "four.ts"];
  f.options.createPaths = [...f.options.paths];
  f.options.contextPaths = ["ref/"];
  f.options.explore = 1;
  f.options.revisions = 1;
  f.options.supplemental = JSON.stringify({ note: "x".repeat(92000) });
  let calls = 0;
  f.options.engine = async (system, data) => {
    if (++calls === 1) return JSON.stringify({ read: path });
    if (calls === 2) {
      const input = JSON.parse(data);
      delete input.observations;
      delete input.scope;
      const rejected = {
        edits: f.options.paths.map((path, i) => ({
          path,
          before: null,
          content: "x".repeat(i < 3 ? 32000 : 1),
        })),
      };
      const size = Buffer.byteLength(JSON.stringify({ ...input, rejected, concerns: [] }));
      const last = rejected.edits.at(-1);
      assert.ok(last && size < 192 * 1024 - 30);
      last.content += "x".repeat(192 * 1024 - 30 - size);
      return JSON.stringify(rejected);
    }
    assert.doesNotMatch(system, /repairEvidence/);
    assert.equal(JSON.parse(data).repairEvidence, undefined);
    return JSON.stringify({ edits: [{ path: "one.ts", before: null, content: "export {};\n" }] });
  };
  let checked = 0;
  await prepareDraft(f.options, async () => {
    if (++checked === 2) throw new RegressionObserved();
  });
  assert.equal(calls, 3);
});

test("Actions pilot stops on denied GitHub writes and revoked publication approval", async () => {
  for (const revoked of [false, true]) {
    const f = fixture();
    let publishing = false;
    let attempts = 0;
    const authorize = f.options.authorize;
    f.options.progress = (stage) => {
      if (stage === "publishing") publishing = true;
    };
    f.options.authorize = async () => {
      if (revoked && publishing) throw Error("approval revoked");
      await authorize();
    };
    const request = f.options.request;
    assert.ok(request);
    f.options.request = async (url, init) => {
      if (init?.method === "POST") {
        attempts++;
        return Response.json({}, { status: 403 });
      }
      return request(url, init);
    };
    await assert.rejects(runDraft(f.options, f.verify));
    assert.ok(publishing);
    assert.equal(attempts, revoked ? 0 : 1);
    assert.deepEqual(f.writes, []);
  }
});

test("a writer credential in the rendered issue title prevents all draft writes", async () => {
  const { options, verify, writes } = fixture();
  await assert.rejects(
    runDraft(
      {
        ...options,
        issueNumber: 7,
        issueTitle: "Update syntheticCanaryTitle",
        gitWriteToken: "syntheticCanaryTitle",
      },
      verify,
    ),
    /Rejected untrusted content/,
  );
  assert.deepEqual(writes, []);
});
test("larger explicitly approved drafts stay bounded on generation and replay", async () => {
  for (const [largeTargets, size, allowed] of [
    [false, 32769, false],
    [true, 49152, true],
    [true, 49153, false],
  ] as const) {
    const before = "a".repeat(size - 1) + "\n",
      after = "b" + before.slice(1);
    const { options, verify, writes } = fixture(false, false, { path, before, after });
    options.largeTargets = largeTargets;
    if (!allowed) {
      await assert.rejects(runDraft(options, verify));
      assert.deepEqual(writes, []);
      continue;
    }
    const result = await runDraft(options, verify);
    assert.deepEqual(await runDraft(options, verify), result);
  }
});

test("a sparse draft can add a specifically authorized sibling test without exposing excluded blobs", async () => {
  const { prepareDraft } = await import("../src/drafts/workflow.ts");
  for (const name of [
    "source.test.tsx",
    "source.spec.ts",
    "source.ts",
    "source.config.ts",
    "nested/source.test.ts",
    "credentials.ts",
  ]) {
    const f = fixture(true);
    f.options.paths = [path, name];
    f.options.createPaths = [name];
    f.options.buildPaths = [path, name];
    f.options.engine = async () =>
      JSON.stringify({ edits: [{ path: name, before: null, content: "export {};\n" }] });
    let checks = 0;
    const run = () =>
      prepareDraft(f.options, async (root) => {
        await assert.rejects(readFile(join(root, "credentials.ts")), { code: "ENOENT" });
        if (++checks === 1) await assert.rejects(readFile(join(root, name)), { code: "ENOENT" });
        else assert.equal(await readFile(join(root, name), "utf8"), "export {};\n");
      });
    if (name === "source.test.tsx" || name === "source.spec.ts") {
      const prepared = await run();
      assert.equal(checks, 2);
      assert.equal(prepared.files.get("credentials.ts")?.excluded, true);
    } else await assert.rejects(run);
    assert.deepEqual(f.writes, []);
  }
});
