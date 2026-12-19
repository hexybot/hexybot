import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { repositoryPolicy } from "../src/compliance/github.ts";
import {
  catalog,
  configure,
  guidance,
  inspectPatch,
  parseConfig,
} from "../src/compliance/index.ts";
import { snapshot } from "../src/core.ts";
import { planKnowledge, research } from "../src/knowledge/index.ts";
import { phase } from "../src/phases.ts";

const settings = { enabled: true, frameworks: ["GDPR", "PCI-DSS", "SOC2", "ISO27001"] };
const config = (options = {}) => configure({ compliance: { ...settings, ...options } })!;
function patch(path: string, ...lines: string[]) {
  return {
    path,
    patch: "@@ -0,0 +1," + lines.length + " @@\n" + lines.map((line) => "+" + line).join("\n"),
  };
}
test("enrollment is explicit, strict and contains no executable rules", () => {
  assert.equal(configure({}), undefined);
  assert.equal(config({ enabled: false }), undefined);
  for (const options of [
    { enabled: "yes" },
    { frameworks: ["GDPR", "GDPR"] },
    { frameworks: ["toString"] },
    { review: { mode: "enforce" } },
    { custom: [{ id: "team", pattern: "." }] },
    { exceptions: [{ expires: "never" }] },
  ])
    assert.throws(() => config(options));
  assert.equal(config({ review: { scheduledAudit: "weekly" } }).review.mode, "advisory");
});
test("remote configuration is read at the pinned SHA and rejects symlinks and duplicate keys", async () => {
  const base = "a".repeat(40),
    root = "b".repeat(40),
    folder = "c".repeat(40),
    id = "d".repeat(40);
  const expected = [
    `/git/commits/${base}`,
    `/git/trees/${root}`,
    `/git/trees/${folder}`,
    `/git/blobs/${id}`,
  ];
  let mode = "100644";
  const bytes = Buffer.from(JSON.stringify({ compliance: settings }));
  const read = async (path: string) => {
    switch (path) {
      case expected[0]:
        return { sha: base, tree: { sha: root } };
      case expected[1]:
        return {
          sha: root,
          truncated: false,
          tree: [{ path: ".hexybot", mode: "040000", type: "tree", sha: folder }],
        };
      case expected[2]:
        return {
          sha: folder,
          truncated: false,
          tree: [{ path: "config.json", mode, type: "blob", sha: id, size: bytes.length }],
        };
      case expected[3]:
        return {
          sha: id,
          encoding: "base64",
          content: bytes.toString("base64"),
          size: bytes.length,
        };
      default:
        throw Error("Unexpected endpoint");
    }
  };
  assert.deepEqual(await repositoryPolicy(read, base), config());
  mode = "120000";
  await assert.rejects(repositoryPolicy(read, base));
  assert.throws(() => parseConfig(Buffer.from('{"compliance":{"enabled":true,"enabled":false}}')));
});

test("each framework has a selectable offline skill with code and docs guidance", async () => {
  for (const [id, entry] of Object.entries(catalog)) {
    const plan = planKnowledge(
      {
        ownerId: 1,
        sources: { audit: { kind: "skill", builtin: entry.skill } },
        repositories: { "2": { use: { checks: "audit" } } },
      },
      { ownerId: 1, repoId: 2, private: true },
      "review",
      [{ path: "app.ts" }],
    );
    const result = await research(plan, {}, async () => {
      throw Error("network");
    });
    const text = result.evidence[0]?.text ?? "";
    assert.ok(text.includes(id) && /doc/i.test(text) && /code/i.test(text), id);
    assert.match(guidance([id as keyof typeof catalog]), /certification/i);
  }
});
test("added code and documented behaviour produce actionable, cross-mapped findings only", () => {
  const p = config({ exclude: ["vendor/"], custom: [{ id: "ORG-9", rule: "payment-log" }] });
  const report = inspectPatch(
    p,
    snapshot([
      patch(
        "src/pay.ts",
        "logger.info(card.cvv)",
        "console.log(user.email)",
        "console.log(redact(user.email))",
      ),
      patch(
        "docs/retention.md",
        "We retain personal data indefinitely.",
        "Never store customer data indefinitely.",
      ),
      patch("src/api.ts", "const options = { rejectUnauthorized: false }"),
      patch("vendor/old.ts", "console.log(user.email)"),
      patch("poem.txt", "console.log(user.email)"),
      { path: "app.js", patch: "@@ -1,2 +1,2 @@\n console.log(user.email)\n-old\n+new" },
      patch(".env", "console.log(user.email)"),
      patch("src/a.ts", "console.log(patient.diagnosis)"),
    ]),
  );
  assert.deepEqual(
    report.findings.map((f) => [f.rule, f.line]),
    [
      ["payment-log", 1],
      ["personal-log", 2],
      ["retention-doc", 1],
      ["tls-verification", 1],
    ],
  );
  const hit = report.findings[0]!;
  assert.ok(hit.controls.includes("ORG-9") && hit.controls.some((c) => c.includes("PCI-DSS")));
  assert.ok(report.findings[3]!.controls.length >= 2);
  assert.ok(hit.fix && hit.verify && hit.evidence && hit.fingerprint);
  assert.doesNotMatch(JSON.stringify(report), /card\.cvv|user\.email/);
  assert.equal(
    inspectPatch(
      config({ frameworks: ["HIPAA"] }),
      snapshot([patch("care.py", "logger.info(patient.diagnosis)")]),
    ).findings.length,
    1,
  );
});
test("exceptions apply to a single fingerprint and expire in UTC", () => {
  const input = snapshot([
    patch("x.ts", "console.log(user.email)"),
    patch("y.ts", "console.log(user.email)"),
  ]);
  const fingerprint = inspectPatch(config(), input).findings[0]!.fingerprint;
  const exception = { fingerprint, owner: "privacy", ticket: "AUD-2", expires: "2027-02-02" };
  const p = config({ exceptions: [exception] });
  assert.deepEqual(
    inspectPatch(p, input, "2027-02-01").findings.map((f) => f.status),
    ["excepted", "open"],
  );
  assert.equal(inspectPatch(p, input, "2027-02-02").findings[0]?.status, "expired");
  assert.throws(() => config({ exceptions: [{ ...exception, expires: "2027-02-30" }] }));
});
test("PR guidance and independent feedback are bound to base policy, with no private exception metadata", async () => {
  const auth = { number: 3, commentId: 2, head: "a".repeat(40), base: "b".repeat(40) };
  const ctx = { repo: "org/project", event: {}, actor: "owner", triggeringActor: "owner" };
  const run = {
    id: "123",
    ctx,
    config: { provider: "command-code" as const, model: "fake" },
    compliance: true,
  };
  let current = config({
    exceptions: [
      {
        fingerprint: "f".repeat(64),
        owner: "private-team",
        ticket: "ZZ-99",
        expires: "2028-12-31",
      },
    ],
  });
  let body = "";
  const api = {
    authorize: async () => auth,
    files: async () => [
      patch("src/pay.ts", "logger.info(card.cvv)"),
      patch(".hexybot/config.json", "{}"),
    ],
    compliance: async (_: unknown, a: typeof auth) => {
      assert.equal(a.base, auth.base);
      return current;
    },
    publish: async (_: unknown, _a: unknown, text: string) => {
      body = text;
    },
  };
  const packet = await phase({ ...run, api, step: "prepare" });
  assert.doesNotMatch(Buffer.from(packet, "base64").toString(), /private-team|ZZ-99/);
  const report = await phase({
    ...run,
    step: "reason",
    packet,
    engine: async (system) => {
      assert.match(system, /PCI-DSS/);
      assert.doesNotMatch(system, /private-team/);
      return '{"findings":[]}';
    },
  });
  const publish = { ...run, step: "publish" as const, api, report };
  await phase(publish);
  assert.match(body, /hexybot compliance audit/);
  assert.match(body, /PCI-DSS Req\. 3.*src\/pay\.ts:1/);
  assert.match(body, /src\/pay.ts:1/);
  assert.doesNotMatch(body, /card\.cvv|private-team|ZZ-99/);
  current = config({ frameworks: ["GDPR"] });
  await assert.rejects(phase(publish), /Stale/);
});
test("CLI baselines, staged feedback, release gate, history and portfolio isolate repositories", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hex-comp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, "repo");
  mkdirSync(cwd);
  mkdirSync(join(cwd, ".hexybot"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  const commit = () => {
    git("add", ".");
    git("commit", "-qm", "test");
    return git("rev-parse", "HEAD");
  };
  const file = join(cwd, "app.ts"),
    policy = join(cwd, ".hexybot/config.json"),
    db = join(dir, "history.sqlite");
  const run = (args: string[], exit = 0, env: Record<string, string> = {}) => {
    const p = spawnSync(
      process.execPath,
      [
        ...(env.GH_TOKEN ? ["--import", join(dir, "github.mjs")] : []),
        resolve("src/cli.ts"),
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        env: { PATH: process.env.PATH, ...env },
      },
    );
    assert.equal(p.status, exit, p.stderr + args.join(" "));
    return p.stdout ? JSON.parse(p.stdout) : undefined;
  };
  const audit = (...args: string[]) => run(["compliance", ...args]);
  writeFileSync(file, "export const value = 1;");
  commit();
  assert.equal(audit("scan").enabled, false);
  assert.equal(audit("audit").enabled, false);
  writeFileSync(
    policy,
    JSON.stringify({
      version: 1,
      compliance: { ...settings, review: { mode: "gate", scheduledAudit: "weekly" } },
    }),
  );
  const base = commit();
  assert.equal(audit("audit", db, "1/2").delta.baseline, true);
  writeFileSync(file, "logger.info(card.cvv)\n");
  writeFileSync(policy, "{}");
  git("add", ".");
  assert.equal(run(["review", "--staged", "--dry-run", "--json"]).compliance.findings.length, 1);
  mkdirSync(join(cwd, ".github/workflows"), { recursive: true });
  writeFileSync(join(cwd, ".github/workflows/hexybot.yml"), "name: HexyBot");
  const head = commit();
  const gate = run(["compliance", "gate", base, head], 2);
  assert.equal(gate.delta.new, 1);
  assert.doesNotMatch(JSON.stringify(gate), /app\.ts/);
  writeFileSync(
    join(dir, "github.mjs"),
    `
    globalThis.fetch = async (url) => {
      const path = new URL(url).pathname;
      if (path === "/repos/demo/project") return Response.json({ id: 2, owner: { id: 1 }, default_branch: "main" });
      if (path === "/repos/demo/project/git/ref/heads/main") return Response.json({ ref: "refs/heads/main", object: { sha: "${base}" } });
      if (path === "/repos/demo/project/pulls/7") return Response.json(process.env.CLOSED ? { number: 7, state: "closed" } : {
        number: 7, state: "open", base: { ref: "main", repo: { id: 2 } }, head: { sha: "${head}", repo: { id: 2 } }
      });
      throw new Error("Unexpected request");
    };
  `,
  );
  const sync = ["compliance", "status-sync", db, "1/2", "demo/project", "7"];
  const optedIn = { GH_TOKEN: "fake", HEXYBOT_COMPLIANCE: "true" };
  assert.equal(run(sync).status, "disabled");
  assert.equal(run(sync, 0, optedIn).status, "findings");
  assert.equal(audit("status", db, "1/2")[0]?.head, head);
  assert.equal(run(sync, 0, { ...optedIn, CLOSED: "1" }).status, "removed");
  assert.deepEqual(audit("status", db, "1/2"), []);
  assert.equal(audit("release", base, head).findings.length, 1);
  git("restore", "--source", base, "--", ".hexybot/config.json");
  commit();
  assert.equal(audit("record", db, "1/2").delta.new.length, 1);
  assert.equal(audit("due", db, "1/2").due, false);
  writeFileSync(file, "logger.info('paid')");
  commit();
  assert.equal(audit("record", db, "1/2").delta.resolved[0]?.path, "app.ts");
  assert.equal(audit("history", db, "1/2").length, 3);
  assert.equal(audit("history", db, "1/3").length, 0);
  assert.equal(audit("portfolio", db, "1/2", "1/3")[1].status, "unknown");
  run(["compliance", "portfolio", db, "1/2", "2/2"], 1);
});

test("structured logging detects direct values and recognizes additional documentation filenames", () => {
  const input = snapshot([
    patch(
      "src/a.ts",
      "logger.info({ cvv, password })",
      "logger.info({ hidden: redact(user.password) })",
      "logger.info({ diagnosis: patient.diagnosis })",
    ),
    patch("docs/guide.markdown", "We retain personal data indefinitely."),
    patch("docs/README", "We retain personal data indefinitely."),
  ]);
  assert.deepEqual(
    inspectPatch(config({ frameworks: [...settings.frameworks, "HIPAA"] }), input).findings.map(
      (f) => [f.rule, f.line],
    ),
    [
      ["payment-log", 1],
      ["credential-log", 1],
      ["health-log", 3],
      ["retention-doc", 1],
      ["retention-doc", 1],
    ],
  );
});

test("concurrent audit readers do not lock the journal or overwrite a newer scan", async (t) => {
  const { journal } = await import("../src/compliance/history.ts");
  const { inspector } = await import("../src/compliance/index.ts");
  const dir = mkdtempSync(join(tmpdir(), "hex-journal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "records.sqlite"),
    id = "1/2";
  const first = journal(path, [id], true);
  const version = first.version(id);
  const second = journal(path, [id], true);
  try {
    const scan = inspector(config());
    scan.file("app.ts", [[1, "const ready = true;"]]);
    const report = scan.report();
    assert.equal(
      second.record(id, { ...report, commit: "b".repeat(40), treeEntries: 1 }, version),
      true,
    );
    assert.equal(
      first.record(id, { ...report, commit: "a".repeat(40), treeEntries: 1 }, version),
      false,
    );
    assert.equal(first.history(id)[0]?.commit, "b".repeat(40));
  } finally {
    second.close();
    first.close();
  }
});
