import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { journal } from "../src/compliance/history.ts";
import { configure, feedback, inspector } from "../src/compliance/index.ts";
import { trace } from "../src/compliance/trace.ts";

const requirement = {
  id: "api/REQ-1",
  framework: "SOC2",
  control: "CC6.1",
  document: "req.md",
  design: "decision.md",
  implementation: "api.ts",
  test: "api.test.ts",
};
const artifact = "api.tar";
const release = { artifact, requirements: [requirement] };
test("the documented release example selects valid guidance and the tested requirement", () => {
  const parsed = configure(JSON.parse(readFileSync("examples/release-evidence.json", "utf8")));
  assert.deepEqual(parsed?.release, { ...release, sbom: "CycloneDX" });
});
const policy = { enabled: true, frameworks: ["SOC2"], release };
const source = "git+https://example.invalid/team/api";
const builder = "https://example.invalid/runner";
const buildType = "https://example.invalid/build/v1";
const externalParameters = { source, target: "production" };
const hash = (input: string) => createHash("sha256").update(input).digest("hex");
const sha256 = hash("artifact-private-bytes");
const subject = [{ name: artifact, digest: { sha256 } }];
const key = () => generateKeyPairSync("ed25519");
const pem = (pair: ReturnType<typeof key>) =>
  pair.publicKey.export({ type: "spki", format: "pem" });
const statement = (predicateType: string, predicate: unknown) => ({
  _type: "https://in-toto.io/Statement/v1",
  subject,
  predicateType,
  predicate,
});
const cyclone = statement("https://cyclonedx.org/bom", {
  bomFormat: "CycloneDX",
  specVersion: "1.6",
  version: 1,
  metadata: {
    component: {
      type: "application",
      name: artifact,
      hashes: [{ alg: "SHA-256", content: sha256 }],
    },
  },
  components: [{ name: "private-library", version: "1.1", type: "library" }],
});
const spdx = statement("https://spdx.dev/Document/v2.3", {
  spdxVersion: "SPDX-2.3",
  SPDXID: "SPDXRef-DOCUMENT",
  name: "api",
  dataLicense: "CC0-1.0",
  documentNamespace: "https://example.invalid/api/spdx",
  creationInfo: { created: "2026-01-01T00:00:00Z", creators: ["Tool: fixture"] },
  documentDescribes: ["SPDXRef-api"],
  packages: [
    {
      name: artifact,
      SPDXID: "SPDXRef-api",
      downloadLocation: "NOASSERTION",
      filesAnalyzed: false,
      checksums: [{ algorithm: "SHA256", checksumValue: sha256 }],
    },
  ],
});
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "hexy-evidence-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, "repo"),
    bundle = join(dir, "evidence"),
    trust = join(dir, "trust.json");
  mkdirSync(cwd);
  mkdirSync(join(cwd, ".hexybot"));
  mkdirSync(bundle);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Example");
  git("config", "user.email", "test@example.invalid");
  const commit = () => {
    git("add", ".");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  const write = (path: string, body: string) => writeFileSync(join(cwd, path), body);
  write(".hexybot/config.json", JSON.stringify({ version: 1, compliance: policy }));
  write("req.md", "[api/REQ-1] Reject anonymous access.");
  write("decision.md", "[api/REQ-1] Check identity before reading records.");
  write("api.ts", "// [api/REQ-1]\nexport const allow = true;");
  write("api.test.ts", 'test("api/REQ-1",()=>assert.equal(allow,false)); // [api/REQ-1]');
  const base = commit();
  write(".hexybot/config.json", "{}");
  write("api.ts", "// [api/REQ-1]\nexport const allow = false; // PRIVATE-CONTENT");
  const head = commit();
  const keys = { provenance: key(), sbom: key(), tests: key() };
  const pins = {
    builder,
    source,
    buildType,
    externalParameters,
    keys: { provenance: pem(keys.provenance), sbom: pem(keys.sbom), tests: pem(keys.tests) },
  };
  writeFileSync(trust, JSON.stringify(pins));
  const artifactPath = join(bundle, "artifact");
  writeFileSync(artifactPath, "artifact-private-bytes");
  function issue(kind: keyof typeof keys, data: unknown, signer = keys[kind]) {
    const payloadType = "application/vnd.in-toto+json";
    const bytes = Buffer.from(typeof data === "string" ? data : JSON.stringify(data));
    const pae = Buffer.concat([
      Buffer.from(`DSSEv1 28 application/vnd.in-toto+json ${bytes.length} `),
      bytes,
    ]);
    const sig = sign(null, pae, signer.privateKey);
    const envelope = {
      payloadType,
      payload: bytes.toString("base64"),
      signatures: [{ sig: sig.toString("base64") }],
    };
    writeFileSync(join(bundle, `${kind}.json`), JSON.stringify(envelope));
    return envelope;
  }
  const dependency = { uri: source, digest: { gitCommit: head } };
  const provenance = {
    buildDefinition: { buildType, externalParameters, resolvedDependencies: [dependency] },
    runDetails: { builder: { id: builder } },
  };
  const build = (definition = provenance.buildDefinition) =>
    issue(
      "provenance",
      statement("https://slsa.dev/provenance/v1", { ...provenance, buildDefinition: definition }),
    );
  const result = (passedTests = [requirement.id], overrides = {}) =>
    issue(
      "tests",
      statement("https://in-toto.io/attestation/test-result/v0.1", {
        configuration: [dependency],
        result: "PASSED",
        passedTests,
        ...overrides,
      }),
    );
  build();
  issue("sbom", cyclone);
  result();
  function run(
    exit = 0,
    mode = "release",
    args = [trust, bundle],
    candidate = head,
    protectedBase = base,
    preload?: string,
  ) {
    const cli = resolve(process.env.TEST_DIST ? "dist/cli.js" : "src/cli.ts");
    const r = spawnSync(
      process.execPath,
      [
        ...(preload ? ["--import", preload] : []),
        cli,
        "compliance",
        mode,
        ...(mode === "release-history" ? [] : [protectedBase, candidate]),
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        env: { PATH: process.env.PATH },
      },
    );
    assert.equal(r.status, exit, r.stderr + r.stdout.slice(0, 350));
    assert.doesNotMatch(
      r.stdout + r.stderr,
      /PRIVATE-CONTENT|private-library|BEGIN PUBLIC|artifact-private-bytes|production/,
    );
    return r.stdout ? JSON.parse(r.stdout) : undefined;
  }
  return {
    dir,
    cwd,
    head,
    base,
    commit,
    write,
    trust,
    pins,
    bundle,
    artifactPath,
    build,
    issue,
    provenance,
    dependency,
    result,
    run,
  };
}

test("a protected release joins signed provenance, inventory and tests to the exact Git links", (t) => {
  const f = fixture(t);
  const report = f.run();
  assert.equal(report.commit, f.head);
  const evidence = report.releaseEvidence;
  assert.equal(evidence.complete, true);
  assert.equal(evidence.artifact.sha256, sha256);
  assert.equal(evidence.provenance.status, "verified");
  assert.equal(evidence.provenance.builder, builder);
  assert.match(evidence.sbom.signer, /^[0-9a-f]{64}$/);
  assert.equal(evidence.sbom.format, "CycloneDX 1.6");
  assert.equal(evidence.sbom.inventory, 1);
  assert.equal(evidence.tests.status, "verified");
  assert.deepEqual(evidence.coverage, { required: 1, verified: 1 });
  const trace = evidence.requirements[0];
  assert.equal(trace.id, requirement.id);
  assert.equal(trace.control, requirement.control);
  assert.equal(trace.status, "verified");
  assert.equal(trace.links.implementation.line, 1);
  assert.equal(trace.links.implementation.changed, true);
  assert.equal(trace.links.design.changed, false);
  f.issue("sbom", spdx);
  assert.equal(f.run().releaseEvidence.sbom.format, "SPDX 2.3");
  const gate = f.run(0, "release-gate");
  assert.equal(gate.hold, false);
  assert.doesNotMatch(JSON.stringify(gate), /api|REQ-1|\.md|example.invalid|sha256/);
});

test("stale or unsigned inputs never pass or leak into a gate", (t) => {
  const f = fixture(t);
  const definition = f.provenance.buildDefinition;
  f.build({
    ...definition,
    resolvedDependencies: [{ ...f.dependency, digest: { gitCommit: f.base } }],
  });
  assert.equal(f.run(3).releaseEvidence.provenance.status, "stale");
  f.build({ ...definition, externalParameters: { ...externalParameters, target: "debug" } });
  assert.equal(f.run(3).releaseEvidence.provenance.status, "mismatch");
  f.build();
  f.issue("sbom", cyclone, key());
  assert.equal(f.run(3).releaseEvidence.sbom.status, "untrusted");
  assert.equal(f.run(3, "release-gate").hold, true);
  f.issue("sbom", cyclone);
  writeFileSync(f.artifactPath, "other bytes");
  const changed = f.run(3).releaseEvidence;
  for (const claim of [changed.provenance, changed.sbom, changed.tests])
    assert.equal(claim.status, "mismatch");
  assert.equal(changed.coverage.verified, 0);
  rmSync(f.artifactPath);
  assert.equal(f.run(3).releaseEvidence.artifact.status, "missing");
});

test("test credit requires the named project, exact revision and a clean signed run", (t) => {
  const f = fixture(t);
  f.result(["other/REQ-1", "api/REQ-10"]);
  const missing = f.run(3).releaseEvidence;
  assert.equal(missing.coverage.verified, 0);
  assert.equal(missing.requirements[0].status, "missing-test");
  f.result(undefined, { failedTests: [requirement.id] });
  assert.equal(f.run(3).releaseEvidence.tests.status, "failed");
  f.result(undefined, { configuration: [{ uri: source, digest: { gitCommit: f.base } }] });
  assert.equal(f.run(3).releaseEvidence.tests.status, "stale");
  f.write("req.md", "[other/REQ-1] Allow access.\n[api/REQ-1] TODO");
  f.write("api.ts", "// [api/REQ-10]\nexport const allow=true");
  rmSync(join(f.cwd, "api.test.ts"));
  symlinkSync("api.ts", join(f.cwd, "api.test.ts"));
  const head = f.commit();
  const trace = f.run(3, "release", undefined, head).releaseEvidence.requirements[0];
  assert.equal(trace.status, "broken-link");
  assert.equal(trace.links.document.status, "unlinked");
  assert.equal(trace.links.implementation.status, "unlinked");
  assert.equal(trace.links.test.status, "unavailable");
});

test("policy rejects unscoped IDs, repeated requirements, excluded, protected and mismatched links", () => {
  for (const patch of [
    { id: "REQ-1" },
    { id: "api/../REQ-1" },
    { framework: "HIPAA" },
    { test: "api.ts" },
    { document: "api.ts" },
    { implementation: ".hexybot/config.json" },
    { test: "vendor/api.ts" },
    { implementation: "app.json" },
    { design: "../req.md" },
  ])
    assert.throws(() =>
      configure({
        compliance: {
          ...policy,
          release: { ...release, requirements: [{ ...requirement, ...patch }] },
        },
      }),
    );
  assert.throws(() =>
    configure({
      compliance: { ...policy, release: { ...release, requirements: [requirement, requirement] } },
    }),
  );
  assert.throws(() => configure({ compliance: { ...policy, exclude: ["api.ts"] } }));
});

test("an incomplete recheck keeps the last verified checkpoint private, stale and scoped", (t) => {
  const f = fixture(t);
  const db = join(f.dir, "history.sqlite");
  const record = (repo: string, code: number) =>
    f.run(code, "release", [f.trust, f.bundle, db, repo]);
  const first = record("12/34", 0).releaseEvidence;
  assert.equal(first.checkpoint.recorded, true);
  assert.equal(first.checkpoint.previous, undefined);
  const wrong = { ...f.dependency, uri: "git+https://example.invalid/other/api" };
  f.build({ ...f.provenance.buildDefinition, resolvedDependencies: [wrong] });
  const next = record("12/34", 3).releaseEvidence;
  assert.equal(next.complete, false);
  assert.equal(next.checkpoint.recorded, false);
  assert.equal(next.checkpoint.previous.stale, true);
  assert.equal(next.checkpoint.previous.commit, f.head);
  assert.equal(next.checkpoint.previous.sha256, sha256);
  assert.equal(next.coverage.verified, 0);
  assert.equal(record("12/35", 3).releaseEvidence.checkpoint.previous, undefined);
  f.build();
  const second = record("12/34", 0).releaseEvidence;
  assert.equal(second.checkpoint.previous.checkedAt, first.checkedAt);
  const summaries = f.run(0, "release-history", [db, "12/34"]);
  assert.deepEqual(
    summaries.map((s: { checkedAt: string }) => s.checkedAt),
    [second.checkedAt, first.checkedAt],
  );
  assert.equal(summaries[0].scope, second.checkpoint.scope);
  assert.equal(summaries[1].sha256, sha256);
  assert.deepEqual(f.run(0, "release-history", [db, "12/35"]), []);
  f.run(1, "release", [f.trust, f.bundle, join(f.cwd, "history.sqlite"), "12/34"]);
});

test("missing evidence, unsafe file paths, ambiguous JSON and empty inventories fail closed", (t) => {
  const f = fixture(t);
  const check = (status: string) => assert.equal(f.run(3).releaseEvidence.sbom.status, status);
  assert.equal(f.run(3, "release", []).releaseEvidence.artifact.status, "missing");
  assert.equal(f.run(0, "gate", []).releaseEvidence, undefined);
  f.write("trust.json", JSON.stringify(f.pins));
  f.run(1, "release", [join(f.cwd, "trust.json"), f.bundle]);
  writeFileSync(join(f.bundle, "trust.json"), JSON.stringify(f.pins));
  f.run(1, "release", [join(f.bundle, "trust.json"), f.bundle]);
  f.issue("sbom", { ...cyclone, subject: [...subject, ...subject] });
  check("mismatch");
  f.issue("sbom", JSON.stringify(cyclone).replace('"name":', '"n\\u0061me":"other","name":'));
  check("invalid");
  f.issue(
    "sbom",
    JSON.stringify(cyclone).replace(`"content":"${sha256}"`, `"content":"${hash("other")}"`),
  );
  check("mismatch");
  f.issue("sbom", JSON.stringify(cyclone).replace(/"components":\[.*\]/, '"components":[]'));
  check("missing-inventory");
  f.issue(
    "sbom",
    JSON.stringify(spdx).replace(
      '"documentDescribes":["SPDXRef-api"]',
      '"documentDescribes":["SPDXRef-other"]',
    ),
  );
  check("mismatch");
  const file = join(f.bundle, "sbom.json");
  rmSync(file);
  check("missing");
  symlinkSync(f.trust, file);
  check("invalid");
});

test("a repository can select only artifact verification, and an unenrolled release gate cannot pass", (t) => {
  const f = fixture(t);
  f.write(
    ".hexybot/config.json",
    JSON.stringify({
      compliance: { enabled: true, frameworks: ["SLSA", "SPDX"], release: { artifact } },
    }),
  );
  const base = f.commit();
  rmSync(join(f.bundle, "tests.json"));
  f.issue("sbom", spdx);
  const report = f.run(0, "release", undefined, f.head, base);
  assert.equal(report.releaseEvidence.complete, true);
  assert.equal(report.releaseEvidence.tests, undefined);
  assert.equal(f.run(1, "release-gate", undefined, f.head, f.head).hold, true);
});

test("an explicit SBOM profile cannot be switched by the candidate", (t) => {
  const f = fixture(t);
  f.write(
    ".hexybot/config.json",
    JSON.stringify({ compliance: { ...policy, release: { artifact, sbom: "SPDX" } } }),
  );
  const base = f.commit();
  assert.equal(
    f.run(3, "release", undefined, f.head, base).releaseEvidence.sbom.status,
    "mismatch",
  );
  f.issue("sbom", spdx);
  assert.equal(f.run(0, "release-gate", undefined, f.head, base).hold, false);
});

test("PR feedback separates release guidance from artifact verification", () => {
  const policy = configure({ compliance: { enabled: true, frameworks: ["SLSA", "SPDX"] } });
  assert.ok(policy);
  const scan = inspector(policy);
  scan.file("api.ts", [[1, "export const ok=true;"]]);
  const message = feedback(scan.report());
  assert.match(message, /release-gate/);
  assert.doesNotMatch(message, /No matches/);
});

function traceFile(path: string, body: string, doc = "[api/REQ-1] Check access.") {
  const parsed = configure({
    compliance: {
      ...policy,
      release: { artifact, requirements: [{ ...requirement, implementation: path }] },
    },
  });
  assert.ok(parsed?.release);
  const links = trace(parsed.release);
  links.head(requirement.document, "1", doc);
  links.head(requirement.design, "2", "[api/REQ-1] Check before reading.");
  links.head(requirement.test, "3", "// [api/REQ-1]\nassert(allowed);");
  links.head(path, "4", body);
  return links.report(new Set([requirement.id]), false, true)[0];
}
test("complete requirements and code may contain pending or placeholder vocabulary", () => {
  const linked = traceFile(
    "api.ts",
    "// [api/REQ-1]\nconst pending = check();",
    "[api/REQ-1] Deny access while approval is pending.",
  );
  assert.equal(linked?.status, "verified");
  assert.equal(
    traceFile(
      "api.ts",
      "const pending = check(); // [api/REQ-1]",
      "[api/REQ-1] Render a placeholder for pending results.",
    )?.status,
    "verified",
  );
  for (const word of ["TODO", "TBD.", "FIXME", "Pending", "placeholder"]) {
    assert.equal(
      traceFile("api.ts", "// [api/REQ-1]\ncheck();", `- [api/REQ-1] ${word}`)?.status,
      "broken-link",
    );
    assert.equal(traceFile("api.ts", `// [api/REQ-1] ${word}\ncheck();`)?.status, "broken-link");
  }
});
test("comments alone cannot earn implementation credit", () => {
  for (const [path, comment, code] of [
    ["api.sql", "-- [api/REQ-1] Reject anonymous access", "SELECT 1;"],
    ["api.ts", "/* [api/REQ-1]\nReject anonymous access.\n*/", "const ok = true;"],
    ["api.js", "/* comment */ /* [api/REQ-1] */ // comment", "check();"],
    ["api.py", "# [api/REQ-1] Check", "check()"],
    ["api.php", "<?php // [api/REQ-1] Reject anonymous access", "check();"],
    ["api.xml", '<?xml version="1.0"?>\n<!-- [api/REQ-1] Empty -->', "<rules/>"],
    ["api.html", "<!-- [api/REQ-1]\nReject access -->", "<main/>"],
    ["api.ps1", "<# [api/REQ-1]\nReject access #>", "Get-Date"],
    ["api.lua", "--[=[ [api/REQ-1]\nReject access ]=]", "check()"],
    ["api.rb", "=begin\n[api/REQ-1] Check\n=end", "check()"],
  ] as const) {
    assert.equal(traceFile(path, comment)?.status, "broken-link", path);
    assert.equal(traceFile(path, `${comment}\n${code}`)?.status, "verified", path);
  }
  assert.equal(traceFile("api.ts", "/* [api/REQ-1] */ check();")?.status, "verified");
  assert.equal(traceFile("api.ts", "// [api/REQ-1]\n--pending;")?.status, "verified");
});
test("invalid checkpoint arguments fail early and journal I/O errors retain the finished report", (t) => {
  const f = fixture(t);
  const run = (db: string, id = "12/34") => f.run(1, "release", [f.trust, f.bundle, db, id]);
  for (const db of [
    "history.sqlite",
    join(f.bundle, "history.sqlite"),
    join(f.cwd, "history.sqlite"),
  ])
    assert.equal(run(db), undefined);
  assert.equal(run(join(f.dir, "unused.sqlite"), "bad"), undefined);
  const broken = join(f.dir, "corrupt.sqlite");
  writeFileSync(broken, "PRIVATE-CONTENT", { mode: 0o600 });
  const report = run(broken);
  assert.equal(report.hold, true);
  assert.equal(report.releaseEvidence.complete, true);
  assert.equal(report.releaseEvidence.checkpoint.recorded, false);
  assert.equal(report.releaseEvidence.checkpoint.status, "failed");
  assert.ok(report.releaseEvidence.checkpoint.fix);
  assert.doesNotMatch(JSON.stringify(report), /corrupt\.sqlite/);
});

test("an artifact replaced while checking signed statements cannot pass", (t) => {
  const f = fixture(t);
  const hook = join(f.dir, "swap.mjs");
  writeFileSync(
    hook,
    [
      'import fs from "node:fs";',
      'import {syncBuiltinESMExports} from "node:module";',
      'import {dirname,join} from "node:path";',
      "const open = fs.openSync;",
      "fs.openSync = (path,...args)=>{",
      ' if(typeof path==="string" && path.endsWith("/sbom.json")){',
      '   const file=join(dirname(path),"artifact");',
      '   fs.renameSync(file,file+".original");',
      '   fs.writeFileSync(file,"different-release-data");',
      " }",
      " return open(path,...args);",
      "}; syncBuiltinESMExports();",
    ].join("\n"),
  );
  const report = f.run(3, "release", undefined, undefined, undefined, hook);
  assert.equal(report.hold, true);
  assert.equal(report.releaseEvidence.complete, false);
  assert.equal(report.releaseEvidence.artifact.status, "changed");
  assert.equal(report.releaseEvidence.coverage.verified, 0);
});
test("an equal-time stale checkpoint cannot displace the first writer", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-tie-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = journal(join(dir, "history.sqlite"), ["1/2"], true);
  try {
    const summary = {
      commit: "c".repeat(40),
      checkedAt: new Date().toISOString(),
      sha256,
      trustDigest: sha256,
      policyDigest: sha256,
      evidenceDigest: sha256,
    };
    db.checkpoint("1/2", "scope", summary);
    const tie = db.checkpoint("1/2", "scope", { ...summary, commit: "a".repeat(40) });
    assert.equal(tie.recorded, false);
    assert.equal(db.checkpoint("1/2", "scope").previous?.commit, summary.commit);
  } finally {
    db.close();
  }
});
test("trust failures produce actionable private reports and safe gate output", (t) => {
  const f = fixture(t);
  for (const input of [
    "PRIVATE-CONTENT",
    JSON.stringify({ ...f.pins, keys: { ...f.pins.keys, tests: "PRIVATE-CONTENT" } }),
    undefined,
  ]) {
    if (input) writeFileSync(f.trust, input);
    else rmSync(f.trust);
    const report = f.run(1);
    assert.equal(report.hold, true);
    assert.equal(report.releaseEvidence.complete, false);
    assert.equal(report.releaseEvidence.trust.status, "invalid");
    assert.ok(report.releaseEvidence.trust.fix);
  }
  const gate = f.run(1, "release-gate");
  assert.equal(gate.hold, true);
  assert.doesNotMatch(JSON.stringify(gate), /example.invalid|\.json|api.tar/);
});
test("requirement IDs in code strings give no comment credit", () => {
  for (const [path, body] of [
    ["api.ts", 'const m = "[api/REQ-1]";'],
    ["api.ts", 'const m = "// [api/REQ-1]";'],
    ["api.ts", 'const m = "/* [api/REQ-1] */"; // other'],
    ["api.ts", 'const m = "x"; // [else/REQ-1]'],
    ["api.sql", "SELECT '-- [api/REQ-1]';"],
    ["api.py", 'message = "# [api/REQ-1]"'],
  ] as const)
    assert.equal(traceFile(path, body)?.status, "broken-link", body);
  assert.equal(traceFile("api.ts", 'const m = "//"; // [api/REQ-1]')?.status, "verified");
  assert.equal(traceFile("api.ts", "/*\n [api/REQ-1]\n */ check()")?.status, "verified");
});

test("SQL dollar-quoted strings cannot supply requirement links or implementation code", () => {
  for (const sql of [
    "SELECT $$ -- [api/REQ-1] $$;",
    "SELECT $tag_2$ /* [api/REQ-1] */ $tag_2$;",
    "SELECT $Body$\n$body$ $$ -- [api/REQ-1]\n$Body$;",
    "SELECT $例$ -- [api/REQ-1] $例$;",
    "SELECT $unfinished$\n-- [api/REQ-1]",
    "-- [api/REQ-1]\n$$example text$$",
  ])
    assert.equal(traceFile("api.sql", sql)?.status, "broken-link", sql);

  for (const sql of [
    "SELECT $$-- example$$; -- [api/REQ-1]",
    "SELECT $tag$example\\$tag$; /* [api/REQ-1] */",
    "SELECT $x$\n-- unrelated\n$x$; -- [api/REQ-1]",
    "SELECT amount$usd$, $1 FROM sales; -- [api/REQ-1]",
  ])
    assert.equal(traceFile("api.sql", sql)?.status, "verified", sql);
});
