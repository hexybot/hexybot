import { designTarget, publishDesignGate, publishEvidence } from "../src/github/design-evidence.ts";
import { GitHubStatusError, object, requireValue as ok } from "../src/github/rest.ts";

try {
  const env = process.env;
  const token = env.GH_TOKEN;
  ok(token && env.GITHUB_REPOSITORY && env.GITHUB_REPOSITORY_ID);
  const repo = { repo: env.GITHUB_REPOSITORY, repoId: Number(env.GITHUB_REPOSITORY_ID) };
  const pull = Number(env.DESIGN_PULL);
  if (process.argv[2] === "resolve") {
    const { base, head } = await designTarget(repo, token).revisions(pull);
    ok(head === env.DESIGN_EXPECTED_HEAD);
    const { appendFile } = await import("node:fs/promises");
    ok(env.GITHUB_OUTPUT && /^[1-9][0-9]*$/.test(env.GITHUB_RUN_ATTEMPT ?? ""));
    await appendFile(
      env.GITHUB_OUTPUT,
      `base=${base}\nhead=${head}\nattempt=${env.GITHUB_RUN_ATTEMPT}\n`,
    );
  } else if (process.argv[2] === "gate-pending" || process.argv[2] === "gate-failed") {
    ok(env.DESIGN_GATE);
    const { base, head } = await designTarget(repo, token).revisions(pull);
    ok(head === env.DESIGN_EXPECTED_HEAD);
    const phase = process.argv[2] === "gate-pending" ? "pending" : "failed";
    const active = await publishDesignGate(
      { ...repo, pull, base, head, scenario: env.DESIGN_SCENARIO },
      { run: Number(env.GITHUB_RUN_ID) },
      JSON.parse(env.DESIGN_GATE),
      token,
      fetch,
      phase,
    );
    if (active && phase === "pending") {
      ok(env.GITHUB_OUTPUT);
      const { appendFile } = await import("node:fs/promises");
      await appendFile(env.GITHUB_OUTPUT, "active=true\n");
    }
  } else {
    ok(
      (process.argv[2] === "publish" || process.argv[2] === "gate") &&
        env.DESIGN_REPORT &&
        env.DESIGN_BASE &&
        env.DESIGN_EXPECTED_HEAD,
    );
    const report = object(JSON.parse(env.DESIGN_REPORT));
    const { base, head, run, attempt, scenario, pull: sourcePull } = object(report.source);
    const requestedScenario = env.DESIGN_SCENARIO ?? "";
    ok(
      report.version === 1 &&
        (scenario ?? "") === requestedScenario &&
        (sourcePull === undefined || sourcePull === pull) &&
        base === env.DESIGN_BASE &&
        head === env.DESIGN_EXPECTED_HEAD &&
        run === Number(env.GITHUB_RUN_ID) &&
        attempt === Number(env.DESIGN_ATTEMPT),
    );
    const scope = {
      ...repo,
      pull,
      scenario: requestedScenario || undefined,
      base: env.DESIGN_BASE,
      head: env.DESIGN_EXPECTED_HEAD,
    };
    const evidence = { ...report, run, attempt, artifact: Number(env.DESIGN_ARTIFACT) };
    if (process.argv[2] === "gate") {
      ok(env.DESIGN_GATE);
      await publishDesignGate(scope, evidence, JSON.parse(env.DESIGN_GATE), token);
    } else {
      await publishEvidence(
        {
          ...scope,
          issue: env.DESIGN_ISSUE ? Number(env.DESIGN_ISSUE) : undefined,
          chromatic: env.DESIGN_CHROMATIC || undefined,
          proposeIssue: env.DESIGN_ISSUE_PROPOSALS === "true",
        },
        evidence,
        token,
      );
    }
  }
} catch (error) {
  if (error instanceof GitHubStatusError) console.error(error.message);
  console.error(
    "Design evidence was rejected. Check the PR revision, private repository, artifact, and workflow permissions.",
  );
  process.exitCode = 1;
}
