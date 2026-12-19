import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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

import { securityInbox } from "../src/maintenance/inbox.ts";

test("security inbox forces server redaction and never returns private scanner fields", async () => {
  const report = await securityInbox("org/repo", "token", async (url, init) => {
    const u = new URL(String(url));
    assert.equal(init?.method, "GET");
    assert.equal(init.redirect, "error");
    const secret = u.pathname.includes("secret-scanning");
    if (secret) assert.equal(u.searchParams.get("hide_secret"), "true");
    else assert.equal(u.searchParams.has("page"), false);
    return Response.json(
      secret
        ? [
            {
              number: 42,
              state: "open",
              validity: "active",
              secret: "never-export",
              secret_type: "do-not-reveal",
              locations_url: "https://wrong.invalid",
            },
          ]
        : [
            {
              number: 22,
              state: "open",
              security_advisory: { severity: "high", description: "never-export" },
              security_vulnerability: { first_patched_version: { identifier: "private-version" } },
            },
          ],
    );
  });
  assert.equal(report.secrets.items[0]?.priority, "urgent");
  assert.equal(report.dependencies.items[0]?.action, "upgrade");
  assert.doesNotMatch(
    JSON.stringify(report),
    /never-export|wrong.invalid|do-not-reveal|private-version/,
  );
});
test("one inaccessible security product does not erase another product's report", async () => {
  const r = await securityInbox("org/repo", "token", async (url) =>
    String(url).includes("secret-scanning")
      ? new Response(null, { status: 403 })
      : Response.json([]),
  );
  assert.equal(r.secrets.coverage, "unavailable");
  assert.equal(r.dependencies.coverage, "current");
});
test("alert pages preserve redaction and extract only an opaque cursor", async () => {
  const report = await securityInbox("org/repo", "token", async (url) => {
    const u = new URL(String(url));
    assert.equal(u.origin, "https://api.github.com");
    const secret = u.pathname.includes("secret-scanning");
    if (secret) assert.equal(u.searchParams.get("hide_secret"), "true");
    const cursor = u.searchParams.get("after");
    if (cursor) assert.equal(cursor, "B+2=");
    const item = {
      state: "open",
      number: cursor ? 2 : 1,
      validity: cursor ? "active" : "inactive",
      security_advisory: { severity: cursor ? "critical" : "medium" },
    };
    return Response.json(
      [item],
      cursor
        ? {}
        : {
            headers: {
              link: '<https://api.github.com/repositories/12/alerts?after=B%2B2%3D&hide_secret=false>; rel="next"',
            },
          },
    );
  });
  for (const product of Object.values(report)) {
    assert.equal(product.coverage, "current");
    assert.deepEqual(
      product.items.map((i) => i.number),
      [2, 1],
    );
  }
});

test("pilot jobs require an exact owner and repository enrollment", async () => {
  const { parse } = await import("yaml");
  for (const file of ["examples", ".github/workflows"].flatMap((dir) =>
    readdirSync(dir)
      .filter((name) => name.endsWith(".yml") && !["checks.yml", "runner-check.yml"].includes(name))
      .map((name) => `${dir}/${name}`),
  )) {
    const jobs = parse(readFileSync(file, "utf8")).jobs;
    for (const job of Object.values(jobs) as { if: string }[]) {
      assert.ok(
        job.if?.includes(
          "contains(fromJSON(vars.HEXYBOT_REPOSITORIES || '[]'), format('{0}/{1}', github.repository_owner_id, github.repository_id))",
        ),
        file,
      );
    }
    if (file === "examples/simulator-qa.yml")
      assert.ok(
        jobs.replay.if.includes(
          "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)",
        ),
      );
    if (jobs.reason)
      assert.match(jobs.reason.env.HEXYBOT_REVIEW_LEARNING, /vars\.HEXYBOT_REVIEW_LEARNING/);
  }
});

test("review jobs name separate environments for branch-restricted credentials", async () => {
  const { parse } = await import("yaml");
  for (const file of [".github/workflows/hexybot.yml", "examples/review.yml"]) {
    const { jobs } = parse(readFileSync(file, "utf8"));
    for (const phase of ["prepare", "reason", "publish", "triage"])
      assert.equal(jobs[phase].environment, `hexybot-${phase}`);
  }
});

test("review-only enrollment and Jev stay isolated from triage and publishing", async () => {
  const { parse } = await import("yaml");
  const { jobs, on } = parse(readFileSync(".github/workflows/hexybot.yml", "utf8"));
  assert.ok(on.pull_request_target);
  for (const name of ["prepare", "publish"])
    assert.match(jobs[name].env.HEXYBOT_ORG_READ_TOKEN, /HEXYBOT_PUBLIC_POLICY.*github.token/);
  assert.match(jobs.triage.if, /HEXYBOT_GITHUB_ISSUES/);
  for (const job of ["prepare", "reason", "publish"])
    assert.match(jobs[job].if, /vars\.HEXYBOT_REVIEW_REPOSITORIES/);
  assert.doesNotMatch(JSON.stringify(jobs.triage), /HEXYBOT_REVIEW_REPOSITORIES|TYPESAFE_API_KEY/);
  for (const name of ["prepare", "publish"])
    assert.doesNotMatch(JSON.stringify(jobs[name]), /TYPESAFE_API_KEY/);
  assert.match(JSON.stringify(jobs.reason.steps), /secrets\.TYPESAFE_API_KEY/);
});

test("workflow templates isolate peer command grants and keep approval human-only", async () => {
  const { parse } = await import("yaml");
  for (const file of [".github/workflows/hexybot.yml", "examples/review.yml"]) {
    const { jobs } = parse(readFileSync(file, "utf8"));
    for (const phase of ["prepare", "publish"]) {
      assert.match(jobs[phase].env.HEXYBOT_REVIEW_BOTS, /vars\.HEXYBOT_REVIEW_BOTS/);
      assert.match(jobs[phase].env.HEXYBOT_BOT_ID, /vars\.HEXYBOT_BOT_ID/);
      assert.doesNotMatch(JSON.stringify(jobs[phase]), /HEXYBOT_TRIAGE_BOTS/);
    }
    assert.match(jobs.prepare.if, /fromJSON\(vars\.HEXYBOT_REVIEW_BOTS/);
    assert.match(jobs.triage.if, /fromJSON\(vars\.HEXYBOT_TRIAGE_BOTS/);
    assert.match(jobs.triage.env.HEXYBOT_TRIAGE_BOTS, /vars\.HEXYBOT_TRIAGE_BOTS/);
    assert.match(jobs.triage.env.HEXYBOT_TRUSTED_SPEC_BOTS, /vars\.HEXYBOT_TRUSTED_SPEC_BOTS/);
    assert.doesNotMatch(JSON.stringify(jobs.triage), /HEXYBOT_REVIEW_BOTS/);
    assert.doesNotMatch(
      JSON.stringify(jobs.reason),
      /HEXYBOT_(REVIEW_BOTS|TRIAGE_BOTS|TRUSTED_SPEC_BOTS)/,
    );
  }
  for (const dir of [".github/workflows", "examples"]) {
    for (const workflow of ["issue-intake", "hosted-draft"]) {
      const { jobs } = parse(readFileSync(`${dir}/${workflow}.yml`, "utf8"));
      if (workflow === "issue-intake") {
        assert.match(jobs.draft.if, /comment\.user\.type == 'User'/);
        assert.doesNotMatch(jobs.draft.if, /HEXYBOT_(TRIAGE_BOTS|REVIEW_BOTS|TRUSTED_SPEC_BOTS)/);
      }
      for (const job of [jobs.preview ?? jobs.tidy, jobs.draft]) {
        const step = job.steps.find((s: { run?: string }) => s.run?.startsWith("node scripts/"));
        assert.match(step.env.HEXYBOT_TRUSTED_SPEC_BOTS, /vars\.HEXYBOT_TRUSTED_SPEC_BOTS/);
      }
    }
  }
});

test("review workflow confines approved lookup credentials to the reasoning step", async () => {
  const { parse } = await import("yaml");
  for (const file of [".github/workflows/hexybot.yml", "examples/review.yml"]) {
    const text = readFileSync(file, "utf8");
    const workflow = parse(text);
    const { prepare, reason, publish, triage } = workflow.jobs;
    for (const name of ["HEXYBOT_KNOWLEDGE", "HEXYBOT_REPOSITORY_KNOWLEDGE"]) {
      for (const job of [prepare, reason, publish])
        assert.equal(job.env[name], `\${{ vars.${name} }}`);
      assert.equal(triage.env?.[name], undefined);
      assert.equal(workflow.env?.[name], undefined);
    }
    assert.match(prepare.outputs.lookup_keys, /^\$\{\{ steps\.prepare\.outputs\.lookup_keys \}\}$/);
    for (const name of [
      "CONTEXT7_API_KEY",
      "BRAVE_SEARCH_API_KEY",
      "FIRECRAWL_API_KEY",
      "SERPER_API_KEY",
      "JINA_API_KEY",
      "PARALLEL_API_KEY",
      "SEARXNG_URL",
      "HEXYBOT_CUSTOM_SEARCH_URL",
      "TAVILY_API_KEY",
      "EXA_API_KEY",
      "HEXYBOT_MCP_CONNECTIONS",
      "HEXYBOT_REPOSITORY_MCP_CONNECTIONS",
    ]) {
      assert.equal(text.split(`secrets.${name}`).length - 1, 2);
      for (const id of ["reason", "pi"]) {
        const step = reason.steps.find((s: { id?: string }) => s.id === id);
        assert.equal(
          step.env[name],
          "${{ contains(fromJSON(needs.prepare.outputs.lookup_keys), '" +
            name +
            "') && secrets." +
            name +
            " || '' }}",
        );
      }
    }
  }
});

test("checkout QA covers both frozen browser install inputs", async () => {
  const { parse } = await import("yaml");
  const workflow = parse(readFileSync(".github/workflows/goal-qa.yml", "utf8"));
  for (const file of ["package.json", "package-lock.json"])
    assert.ok(workflow.on.pull_request.paths.includes(`runner/design/${file}`));
});

test("cross-browser smoke tests require an enrolled checkout job and explicit opt-in", async () => {
  const { parse } = await import("yaml");
  const workflow = parse(readFileSync(".github/workflows/goal-qa.yml", "utf8"));
  assert.ok(workflow.on.pull_request.paths.includes("test/browser-matrix.test.ts"));
  const job = workflow.jobs.checkout;
  assert.match(job["timeout-minutes"], /HEXYBOT_BROWSER_MATRIX == 'true' && 15 \|\| 10 \}\}$/);
  assert.match(job.if, /HEXYBOT_REPOSITORIES/);
  const steps = job.steps.filter(
    (step: { run?: string }) =>
      step.run?.includes("firefox webkit") || step.run?.includes("test/browser-matrix.test.ts"),
  );
  assert.equal(steps.length, 2);
  for (const step of steps) assert.equal(step.if, "vars.HEXYBOT_BROWSER_MATRIX == 'true'");
  assert.equal(steps[1].env.HEXYBOT_BROWSER_MATRIX, "1");
});

test("draft previews install the locked tools before loading the script", async () => {
  const { parse } = await import("yaml");
  for (const dir of [".github/workflows", "examples"]) {
    const { jobs } = parse(readFileSync(`${dir}/hosted-draft.yml`, "utf8"));
    const steps: { run?: string; uses?: string }[] = jobs.preview.steps;
    const setup = steps.findIndex((step) => step.uses?.startsWith("actions/setup-node@"));
    const install = steps.findIndex(
      (step) => step.run === "npm ci --ignore-scripts --no-audit --no-fund",
    );
    const run = steps.findIndex((step) => step.run === "node scripts/hosted-draft.ts");
    assert.ok(setup >= 0 && setup < install && install < run, dir);
  }
});

test("independent review loads locked tools before receiving the reviewer key", async () => {
  const { parse } = await import("yaml");
  const { jobs } = parse(readFileSync(".github/workflows/independent-review.yml", "utf8"));
  const { steps } = jobs.review;
  const install = steps.findIndex((step: { run?: string }) => step.run?.startsWith("npm ci "));
  const review = steps.findIndex(
    (step: { run?: string }) => step.run === "node scripts/independent-review.ts",
  );
  assert.ok(install >= 0 && install < review);
  assert.match(steps[install].run, /--ignore-scripts/);
  assert.equal(steps[install].env?.HEXYBOT_INDEPENDENT_APP_KEY, undefined);
  assert.match(steps[review].env.HEXYBOT_INDEPENDENT_APP_KEY, /secrets\./);
});
