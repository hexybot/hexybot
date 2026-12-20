import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { setup } from "../src/teams.ts";

const cli = fileURLToPath(
  new URL(process.env.TEST_DIST ? "../dist/cli.js" : "../src/cli.ts", import.meta.url),
);
test("offline preview uses only the index and leaves both trees unchanged", () => {
  const cwd = mkdtempSync(join(tmpdir(), "hexy-cli-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  const cmd = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ["--permission", "--allow-fs-read=*", "--allow-child-process", cli, ...args],
      { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: cwd } },
    );
  try {
    git("init", "--quiet");
    const preview = ["review", "--staged", "--dry-run", "--json"];
    assert.equal(cmd(...preview).status, 0);
    writeFileSync(join(cwd, "main.ts"), "staged\n");
    writeFileSync(join(cwd, ".env"), "unique-hidden-value\n");
    git("add", ".");
    writeFileSync(join(cwd, "main.ts"), "unstaged\n");
    const index = git("ls-files", "--stage");
    const result = cmd(...preview);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).snapshot.skipped.length, 1);
    assert.match(result.stdout, /staged/);
    assert.doesNotMatch(result.stdout, /unstaged|unique-hidden-value/);
    assert.deepEqual(git("ls-files", "--stage"), index);
    assert.equal(readFileSync(join(cwd, "main.ts"), "utf8"), "unstaged\n");
    assert.equal(existsSync(join(cwd, ".hexybot")), false);
    assert.equal(cmd("review", "--staged", "--provider", "command-code").status, 1);
    assert.equal(cmd("review", "--staged").status, 2);
    assert.equal(cmd("review", "--bogus").status, 2);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("account diagnostics stay offline and logout removes only HexyBot's stored credential", () => {
  const cwd = mkdtempSync(join(tmpdir(), "hexy-account-"));
  const cmd = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: cwd,
        CMD_API_KEY: "synthetic-value",
        HEXYBOT_PI_API_KEY: "synthetic-pi-value",
      },
    });
  try {
    const directory = join(cwd, ".hexybot");
    mkdirSync(directory, { mode: 0o700 });
    const file = join(directory, "codex.json");
    writeFileSync(file, "synthetic-content", { mode: 0o600 });
    const info = cmd("doctor");
    assert.equal(info.status, 0, info.stderr);
    assert.match(info.stdout, /file present/);
    assert.doesNotMatch(info.stdout + info.stderr, /synthetic/);
    assert.match(info.stdout, /Pi API key set/);
    const json = cmd("doctor", "--json");
    assert.equal(json.status, 0, json.stderr);
    assert.deepEqual(JSON.parse(json.stdout), {
      node: process.versions.node,
      codexLoginFile: "present",
      commandCode: "configured",
      openAI: "unconfigured",
      pi: "configured",
    });
    assert.doesNotMatch(json.stdout + json.stderr, /synthetic/);
    assert.equal(cmd("logout", "codex").status, 0);
    assert.equal(existsSync(file), false);
    assert.ok(existsSync(directory));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("GitHub installer previews its exact pinned workflow, refuses overwrite and symlink paths", () => {
  const cwd = mkdtempSync(join(tmpdir(), "hexy-setup-"));
  const init = (...args: string[]) =>
    spawnSync(process.execPath, [cli, "init", "--github", ...args], { cwd, encoding: "utf8" });
  try {
    const preview = init("--dry-run");
    assert.equal(preview.status, 0, preview.stderr);
    assert.equal(existsSync(join(cwd, ".github")), false);
    const pins = preview.stdout.match(/hexybot\/hexybot@[a-f0-9]{40}/g) ?? [];
    assert.equal(pins.length, 6);
    assert.equal(new Set(pins).size, 1);
    symlinkSync(cwd, join(cwd, ".github"));
    assert.equal(init().status, 1);
    rmSync(join(cwd, ".github"));
    assert.equal(init().status, 0);
    const file = join(cwd, ".github/workflows/hexybot.yml");
    assert.equal(readFileSync(file, "utf8").trim(), preview.stdout.trim());
    writeFileSync(file, "owned");
    assert.equal(init().status, 1);
    assert.equal(readFileSync(file, "utf8"), "owned");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("offline analysis, cache and admin commands use explicit inputs", () => {
  const cwd = mkdtempSync(join(tmpdir(), "hexy-admin-"));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: cwd, HEXYBOT_STATE_SECRET: "fake".repeat(10) },
    });
  try {
    execFileSync("git", ["init", "-q"], { cwd });
    const analysis = run("analyze", "--staged");
    assert.equal(analysis.status, 0, analysis.stderr);
    assert.ok(JSON.parse(analysis.stdout).coverage);
    assert.equal(JSON.parse(analysis.stdout).continuations, undefined);
    const paged = run("analyze", "--staged", "--pages");
    assert.equal(paged.status, 0, paged.stderr);
    assert.deepEqual(JSON.parse(paged.stdout).continuations, []);
    assert.equal(run("review", "--staged", "--pages").status, 2);
    writeFileSync(
      join(cwd, "scope.json"),
      JSON.stringify({ repository: "a/b", tree: "b".repeat(40), policy: "1".repeat(64) }),
    );
    writeFileSync(join(cwd, "paths.json"), JSON.stringify(["lib/a.ts"]));
    const map = run("map", "scope.json", "paths.json");
    assert.equal(map.status, 0);
    assert.ok(JSON.parse(map.stdout).checksum);
    writeFileSync(
      join(cwd, "config.json"),
      JSON.stringify({
        repo: "org/project",
        repoId: 1,
        installation: 23,
        owners: [4],
        maxCalls: 3,
        enabled: true,
        mode: "triage",
      }),
    );
    for (const op of [
      "pause",
      "pending",
      "status",
      "resume",
      "cost",
      "config",
      "export",
      "rollback",
    ])
      assert.equal(run("admin", op, "config.json", "store.sqlite").status, 0, op);
    assert.equal(run("admin", "delete", "config.json", "store.sqlite", "wrong").status, 1);
    assert.equal(run("admin", "delete", "config.json", "store.sqlite", "23/1").status, 0);
    assert.equal(
      run("review", "--staged", "--acp", "config.json", "--provider", "codex").status,
      2,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("offline orchestration check lists destinations and maximum calls", () => {
  const output = execFileSync(
    process.execPath,
    [cli, "orchestration", "examples/orchestration.json"],
    { encoding: "utf8" },
  );
  const plan = JSON.parse(output);
  assert.equal(plan.review.mode, "solo");
  assert.equal(plan.handle.mode, "council");
  assert.equal(plan.draft.mode, "team");
  assert.equal(plan.draft.calls, 3);
  assert.doesNotMatch(output, /Bearer/);
});

test("GitHub settings export round-trips multi-provider routing without credentials", () => {
  const output = execFileSync(
    process.execPath,
    [cli, "orchestration", "examples/mixed-models.json", "--github"],
    { encoding: "utf8", env: { ...process.env, HEXYBOT_MODEL_KEY_DEEP: "private-fixture" } },
  );
  assert.doesNotMatch(output, /private-fixture/);
  const env = parseEnv(output);
  assert.equal(Object.keys(env).length, 5);
  const plan = setup(env);
  assert.deepEqual(
    plan.resolve("handle").members.map((m) => m.provider),
    ["command-code", "openai", "pi/anthropic"],
  );
  assert.equal(plan.resolve("draft").calls, 4);
});

test("settings export rejects unexpected values before printing any variables", () => {
  const dir = mkdtempSync(join(tmpdir(), "settings-"));
  try {
    const file = join(dir, "settings.json");
    for (const bad of [
      [],
      { model: ["abc"] },
      { provider: false },
      { model: `sk-${"a".repeat(24)}` },
      {
        profiles: { deep: { provider: "openai", model: "abc", secret: "HEXYBOT_MODEL_KEY_OTHER" } },
      },
      { orchestration: { teams: [] } },
    ]) {
      writeFileSync(file, JSON.stringify(bad));
      const result = spawnSync(process.execPath, [cli, "orchestration", file, "--github"], {
        encoding: "utf8",
      });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const method of ["load", "resume"])
  test(`ACP named session recovers via ${method}, ignores history and resets after validation`, () => {
    const home = mkdtempSync(join(tmpdir(), "hex-session-"));
    const cwd = join(home, "repo");
    mkdirSync(cwd);
    try {
      const executable = join(home, "agent");
      const profile = join(home, "agent.json");
      const log = join(home, "log");
      const source = `#!${process.execPath}
 const fs=require("node:fs");
 const log=${JSON.stringify(log)};
 const send=packet=>console.log(JSON.stringify({jsonrpc:"2.0",...packet}));
 const update=text=>send({method:"session/update",params:{sessionId:"private-id",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text}}}});
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {id,method,params}=JSON.parse(line);
 const result=data=>send({id,result:data});
 if(method==="initialize")return result({protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:${method === "resume" ? "{resume:{}}" : "{}"}}});
 if(method==="session/prompt"){
 if(fs.existsSync(log+".bad")){update("invalid");return result({stopReason:"end_turn"});}
 if(!fs.existsSync(log+".ok"))return result({stopReason:"max_turn_requests"});
 update('{"findings":[]}');return result({stopReason:"end_turn"});
 }
 fs.appendFileSync(log,method+" "+process.cwd()+"\\n");
 if(method==="session/new")return result({sessionId:"private-id"});
 if(params.sessionId!=="private-id"||method!=="session/${method}")process.exit(3);
 if(method==="session/load")update("old response");
 result({});
 });`;
      writeFileSync(executable, source, { mode: 0o700 });
      writeFileSync(
        profile,
        JSON.stringify({
          executable,
          sha256: createHash("sha256").update(source).digest("hex"),
          envAllowlist: ["FIXTURE_SCOPE"],
        }),
      );
      const stage = (s: string) => {
        writeFileSync(join(cwd, "a.ts"), s);
        execFileSync("git", ["add", "a.ts"], { cwd });
      };
      execFileSync("git", ["init", "--quiet"], { cwd });
      stage("test");
      const run = (scope: string, ...args: string[]) =>
        spawnSync(
          process.execPath,
          [cli, "review", "--staged", "--acp", profile, "--session", "feature", "--json", ...args],
          {
            cwd,
            encoding: "utf8",
            env: { HOME: home, PATH: process.env.PATH, FIXTURE_SCOPE: scope },
          },
        );
      assert.equal(run("alpha").status, 1);
      const first = readFileSync(log, "utf8").trim();
      assert.match(first, /^session\/new /);
      const workspace = first.slice("session/new ".length);
      const lock = new DatabaseSync(join(dirname(workspace), "lock.sqlite"));
      try {
        lock.exec("BEGIN IMMEDIATE");
        assert.equal(run("alpha", "--restart").status, 1);
      } finally {
        lock.close();
      }
      assert.equal(run("beta").status, 1);
      stage("changed");
      assert.equal(run("alpha").status, 1);
      assert.equal(readFileSync(log, "utf8").trim(), first);
      stage("test");
      writeFileSync(`${log}.bad`, "");
      assert.equal(run("alpha").status, 1);
      rmSync(`${log}.bad`);
      writeFileSync(`${log}.ok`, "");
      const resumed = run("alpha");
      assert.equal(resumed.status, 0, resumed.stderr);
      assert.deepEqual(JSON.parse(resumed.stdout).findings, []);
      assert.doesNotMatch(resumed.stdout + resumed.stderr, /private-id/);
      assert.equal(
        readFileSync(log, "utf8").trim().split("\n")[2],
        first.replace("session/new", `session/${method}`),
      );
      rmSync(`${log}.ok`);
      assert.equal(run("alpha").status, 1);
      assert.equal(run("beta", "--restart").status, 1);
      assert.deepEqual(
        readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .slice(-2)
          .map((s) => s.split(" ")[0]),
        ["session/new", "session/new"],
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

test("draft preflight checks the committed tree without exposing source or paths", () => {
  const cwd = mkdtempSync(join(tmpdir(), "hexy-tree-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  const run = () => spawnSync(process.execPath, [cli, "preflight"], { cwd, encoding: "utf8" });
  try {
    git("init", "-q", "--object-format=sha1");
    const commit = () => {
      git("add", "-f", ".");
      git(
        "-c",
        "user.name=fixture",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-qm",
        "fixture",
      );
    };
    mkdirSync(join(cwd, ".husky"));
    writeFileSync(join(cwd, ".husky/pre-commit"), "private content");
    writeFileSync(join(cwd, ".pre-commit-config.yaml"), "private content");
    writeFileSync(join(cwd, "package.json"), '{"lint-staged":{"*":"private content"}}');
    writeFileSync(join(cwd, "main.ts"), "private content");
    commit();
    writeFileSync(join(cwd, "package.json"), "{}");
    const first = run();
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.equal(JSON.parse(first.stdout).eligible, true);
    assert.deepEqual(JSON.parse(first.stdout).hookTooling, ["Husky", "pre-commit", "lint-staged"]);
    assert.doesNotMatch(first.stdout, /private content|package.json|pre-commit-config/);
    writeFileSync(join(cwd, ".env"), "private content");
    commit();
    const blocked = run();
    assert.equal(blocked.status, 1);
    assert.equal(JSON.parse(blocked.stdout).eligible, false);
    assert.doesNotMatch(blocked.stdout + blocked.stderr, /private content|main\.ts|\.env/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("skill import and staged knowledge previews stay offline, scoped and free of skill bodies", () => {
  const cwd = mkdtempSync(join(tmpdir(), "hexy-skills-"));
  try {
    const cmd = (args: string[], config?: unknown) =>
      spawnSync(
        process.execPath,
        ["--permission", "--allow-fs-read=*", "--allow-child-process", cli, ...args],
        {
          cwd,
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            HOME: cwd,
            HEXYBOT_KNOWLEDGE: JSON.stringify(config),
            CONTEXT7_API_KEY: "synthetic-key",
          },
        },
      );
    execFileSync("git", ["init", "-q"], { cwd });
    writeFileSync(
      join(cwd, "SKILL.md"),
      "---\nname: boundary-check\ndescription: Check edge cases\n---\nConsider empty input.",
    );
    writeFileSync(join(cwd, "example.ts"), "import 'sample';");
    execFileSync("git", ["add", "example.ts"], { cwd });
    const skill = cmd(["skill", "SKILL.md"]);
    assert.equal(skill.status, 0, skill.stderr);
    const root = execFileSync(process.execPath, ["-p", "process.cwd()"], {
      cwd,
      encoding: "utf8",
    }).trim();
    const config = {
      ownerId: 41,
      sources: {
        edge: JSON.parse(skill.stdout),
        docs: { kind: "context7", package: "sample", library: "/test/sample" },
      },
      defaults: { a: "edge", b: "docs" },
      repositories: { 12: { root, private: true } },
    };
    const args = ["review", "--staged", "--dry-run", "--json"];
    const result = cmd(args, config);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(
      JSON.parse(result.stdout).knowledge.map((s: { id: string }) => s.id),
      ["edge", "docs"],
    );
    assert.doesNotMatch(result.stdout, /empty input|synthetic-key/);
    assert.equal(
      JSON.parse(cmd(args, { ...config, repositories: { 12: { root: "/another" } } }).stdout)
        .knowledge,
      undefined,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
