import assert from "node:assert/strict";
import test from "node:test";
import { orgPage, reviewChecks, reviewReport } from "../src/automation/review-setup.ts";

const repo = { repo: "org/one", repoId: 42, ownerId: 7, defaultBranch: "main" };
const list = (field: string, rows: unknown[]) => ({ [field]: rows, total_count: rows.length });
function fixture(overrides: Record<string, unknown> = {}) {
  const endpoints: Record<string, unknown> = {
    "actions/workflows": list("workflows", [
      { path: ".github/workflows/hexybot.yml", state: "active" },
    ]),
    "contents/.github/workflows/hexybot.yml": {
      encoding: "base64",
      content: Buffer.from(
        "jobs:\n" +
          ["prepare", "reason", "publish"]
            .map(
              (phase) =>
                `  ${phase}:\n    steps:\n      - uses: hexybot/hexybot@${"a".repeat(40)}\n`,
            )
            .join(""),
      ).toString("base64"),
    },
    "actions/variables": list("variables", []),
    "actions/organization-variables": list("variables", [
      { name: "HEXYBOT_REPOSITORIES", value: '["7/42"]' },
    ]),
    environments: list(
      "environments",
      ["prepare", "reason", "publish"].map((kind) => ({
        name: "hexybot-" + kind,
        deployment_branch_policy: { custom_branch_policies: true },
      })),
    ),
    ...overrides,
  };
  return async (path: string) => {
    assert.ok(path.startsWith("repos/org/one/"));
    const key = path.slice(14).split("?")[0] ?? "";
    if (Object.hasOwn(endpoints, key)) return endpoints[key];
    if (key.endsWith("/deployment-branch-policies"))
      return list("branch_policies", [{ name: "main", type: "branch" }]);
    if (key.endsWith("/secrets"))
      return list("secrets", [
        { name: key.includes("reason") ? "HEXYBOT_MODEL_KEY" : "HEXYBOT_ORG_READ_TOKEN" },
      ]);
    throw Error("sensitive debug text");
  };
}
test("Actions checks honor inherited enrollment and protected environment keys", async () => {
  const report = await reviewChecks(repo, fixture());
  assert.ok(report.length >= 5);
  assert.ok(
    report.every((c) => c.state === "pass"),
    JSON.stringify(report),
  );
});
test("a repository override beats organization enrollment, partial and denied reads stay unknown", async () => {
  const report = await reviewChecks(
    repo,
    fixture({
      "actions/workflows": { total_count: 101, workflows: [] },
      "actions/variables": list("variables", [
        { name: "HEXYBOT_REPOSITORIES", value: '["7/55"]' },
        { name: "OTHER", value: "sensitive" },
      ]),
      environments: undefined,
    }),
  );
  const html = reviewReport(repo, report);
  assert.match(html, /7\/42/);
  assert.match(html, /Unverified/);
  assert.doesNotMatch(html, /sensitive|7\/55/);
  assert.equal(report.find((c) => c.label === "Enrollment")?.state, "fix");
  assert.equal(report.find((c) => c.label === "Review workflow")?.state, "unknown");
});
test("disabled workflows, missing environments and unprotected keys have actionable fixes", async () => {
  const html = reviewReport(
    repo,
    await reviewChecks(
      repo,
      fixture({
        "actions/workflows": list("workflows", [
          { path: ".github/workflows/hexybot.yml", state: "disabled_manually" },
        ]),
        environments: list("environments", []),
        "actions/secrets": list("secrets", [{ name: "HEXYBOT_MODEL_KEY" }]),
      }),
    ),
  );
  assert.match(html, /Enable/);
  assert.match(html, /hexybot-reason/);
  assert.match(html, /repository secret/i);
});
test("organization discovery limits the page and excludes other organizations and non-admin repositories", async () => {
  const org = await orgPage("org", 2, async (path) => {
    assert.match(path, /orgs\/org\/repos\?.*page=2$/);
    const row = { id: 42, owner: { id: 7 }, full_name: "org/one", permissions: { admin: true } };
    return [
      row,
      { ...row, full_name: "other/one" },
      { ...row, permissions: { admin: false } },
      { ...row, full_name: "org/<script>" },
    ];
  });
  assert.deepEqual(
    org.items.map((r) => r.repo),
    ["org/one"],
  );
  await assert.rejects(orgPage("../user", 1, async () => []));
});

test("shared onboarding lists only unconfigured admin repositories in a managed installation", async () => {
  const { githubLogin } = await import("../src/automation/operator-login.ts");
  const login = githubLogin(
    undefined,
    "https://dashboard.example",
    "client123",
    "x".repeat(40),
    async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === "/login/oauth/access_token")
        return Response.json({ access_token: "mock", token_type: "bearer" });
      if (path === "/user/installations")
        return Response.json({ installations: [{ id: 8 }, { id: 9 }] });
      assert.equal(path, "/user/installations/8/repositories");
      return Response.json({
        repositories: ["one", "two", "hidden", "other"].map((item, index) => ({
          id: index + 1,
          full_name: "org/" + item,
          permissions: { admin: item !== "other" },
        })),
      });
    },
  );
  const flow = login.start();
  const id = await login.finish(
    flow.cookie,
    new URL(flow.url).searchParams.get("state") ?? "",
    "mock",
  );
  const result = await login.inventory(
    id,
    [{ repoId: 1, repo: "org/one", installation: 8 }],
    new Set([1, 3]),
  );
  assert.deepEqual(result.missing, [{ repoId: 2, repo: "org/two", installation: 8 }]);
});

test("local inspection selects a discovered repository and links to the right setup path", async () => {
  const { inspectSetup } = await import("../src/automation/setup.ts");
  const read = async (path: string) =>
    path === "user"
      ? { id: 11 }
      : path === "repos/org/one"
        ? { id: 42, owner: { id: 7 }, full_name: "org/one", default_branch: "main" }
        : fixture()(path);
  const page = await inspectSetup(new URLSearchParams({ inspect: "org/one" }), read);
  assert.match(page, /Actions checks · org\/one/);
  assert.match(page, /value="42"/);
  assert.match(page, /target=gateway/);
  const failure = await inspectSetup(new URLSearchParams({ inspect: "bad/../value" }), read);
  assert.match(failure, /Could not inspect/);
  assert.doesNotMatch(failure, /bad\/\.\./);
});

test("setup reports the installed review pin and detects mixed phase revisions", async () => {
  const pin = "a".repeat(40);
  const workflow = (publish: string) =>
    "jobs:\n" +
    ["prepare", "reason", "publish"]
      .map(
        (phase) =>
          `  ${phase}:\n    steps:\n      - uses: hexybot/hexybot@${phase === "publish" ? publish : pin}\n`,
      )
      .join("");
  for (const [publish, state] of [
    [pin, "pass"],
    ["b".repeat(40), "fix"],
  ] as const) {
    const checks = await reviewChecks(
      repo,
      fixture({
        "contents/.github/workflows/hexybot.yml": {
          encoding: "base64",
          content: Buffer.from(workflow(publish)).toString("base64"),
        },
      }),
    );
    assert.equal(checks.find((check) => check.label === "Review pin")?.state, state);
  }
});

test("setup checks all eight HexyBot references in the standard workflow", async () => {
  const { readFileSync } = await import("node:fs");
  const example = readFileSync(new URL("../examples/review.yml", import.meta.url), "utf8");
  const pins = [...example.matchAll(/(?:hexybot\/hexybot@|ref: )([a-f0-9]{40})/g)];
  assert.equal(pins.length, 8);
  for (const [index, match] of pins.entries()) {
    const pin = match[1] ?? "";
    const offset = match.index + match[0].length - pin.length;
    const modified = example.slice(0, offset) + "0".repeat(40) + example.slice(offset + 40);
    const checks = await reviewChecks(
      repo,
      fixture({
        "contents/.github/workflows/hexybot.yml": {
          encoding: "base64",
          content: Buffer.from(modified).toString("base64"),
        },
      }),
    );
    assert.equal(
      checks.find((check) => check.label === "Review pin")?.state,
      "fix",
      `reference ${index + 1}`,
    );
  }
});

test("setup validates either optional progress job independently", async () => {
  for (const stage of ["progress", "finish"]) {
    for (const mixed of [true, false]) {
      const source =
        "jobs:\n" +
        ["prepare", "reason", "publish", stage]
          .map(
            (name) =>
              `  ${name}:\n    steps:\n      - uses: hexybot/hexybot@${(name === stage && mixed ? "b" : "a").repeat(40)}\n`,
          )
          .join("");
      const checks = await reviewChecks(
        repo,
        fixture({
          "contents/.github/workflows/hexybot.yml": {
            encoding: "base64",
            content: Buffer.from(source).toString("base64"),
          },
        }),
      );
      const pin = checks.find((check) => check.label === "Review pin");
      assert.equal(pin?.state, mixed ? "fix" : "pass", stage);
      if (mixed) assert.match(pin?.message ?? "", new RegExp(stage + " step 1"));
    }
  }
});
