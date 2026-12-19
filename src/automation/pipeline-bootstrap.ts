import { execFileSync } from "node:child_process";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { secretPath } from "../drafts/tree.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import { inspectWorkflow } from "../sources/discovery.ts";
import type { Suite } from "../sources/verification.ts";

function simulator(platform: "ios" | "android", script: string) {
  const job = platform === "ios" ? "iOS simulator" : "Android emulator";
  const runner = platform === "ios" ? "macos-15" : "ubuntu-24.04";
  return `name: HexyBot ${job}
on:
  workflow_dispatch:
    inputs:
      candidate_sha:
        type: string
        required: true
permissions:
  contents: read
jobs:
  simulator:
    name: ${job}
    if: >-
      github.ref == format('refs/heads/{0}', github.event.repository.default_branch) &&
      startsWith(vars.HEXYBOT_REPOSITORIES, '[') &&
      endsWith(vars.HEXYBOT_REPOSITORIES, ']') &&
      contains(fromJSON(vars.HEXYBOT_REPOSITORIES || '[]'), format('{0}/{1}', github.repository_owner_id, github.repository_id))
    runs-on: ${runner}
    timeout-minutes: 30
    env:
      CANDIDATE: \${{ inputs.candidate_sha }}
    steps:
      - name: Validate the requested revision
        run: '[[ "$CANDIDATE" =~ ^[a-f0-9]{40}$ ]]'
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with:
          ref: \${{ inputs.candidate_sha }}
          persist-credentials: false
      - name: HexyBot verified \${{ inputs.candidate_sha }} attempt \${{ github.run_attempt }}
        run: test "$(git rev-parse HEAD)" = "$CANDIDATE"
      - name: Replay the repository suite
        env:
          HEXYBOT_EVIDENCE_DIR: \${{ runner.temp }}/hexybot-evidence
        run: |
          mkdir -p "$HEXYBOT_EVIDENCE_DIR"
          bash -- '${script}'
      - name: Archive reviewed evidence files
        if: success() || failure()
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9
        with:
          name: hexybot-${platform}-attempt-\${{ github.run_attempt }}
          path: |
            \${{ runner.temp }}/hexybot-evidence/*.png
            \${{ runner.temp }}/hexybot-evidence/report.md
            \${{ runner.temp }}/hexybot-evidence/result.json
          if-no-files-found: warn
          retention-days: 7
`;
}

function releaseWorkflow(template: string) {
  const workflow = object(parse(template, { maxAliasCount: 0 }));
  const trigger = object(object(workflow.on).workflow_dispatch);
  const { operation, sha, apply } = object(trigger.inputs);
  return stringify({
    ...workflow,
    on: {
      workflow_dispatch: {
        ...trigger,
        inputs: {
          operation: { ...object(operation), options: ["release"], default: "release" },
          sha,
          apply,
        },
      },
    },
    jobs: { release: object(object(workflow.jobs).release) },
  });
}

export function bootstrapPipelines(
  root: string,
  input?: unknown,
  apply = false,
  governanceTemplate?: string,
) {
  const git = (...args: string[]) =>
    execFileSync("git", ["--no-lazy-fetch", "--no-replace-objects", ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer: 8 * 1024 * 1024,
    });
  ok(realpathSync(root) === realpathSync(git("rev-parse", "--show-toplevel").trim()));
  const head = git("rev-parse", "--verify", "HEAD^{commit}").trim();
  const entries = new Map<string, { hash: string; size: number }>();
  let inventory: string;
  try {
    inventory = git("ls-tree", "--full-tree", "-rlz", head);
  } catch (error) {
    throw Error(
      "Could not inventory the committed tree within the setup limits. Use a smaller checkout or connect its workflows manually.",
      { cause: error },
    );
  }
  for (const line of inventory.split("\0").filter(Boolean)) {
    const tab = line.indexOf("\t");
    const [mode, , hash, size] = line.slice(0, tab).trim().split(/ +/);
    const path = line.slice(tab + 1);
    if (hash && (mode === "100644" || mode === "100755") && !secretPath(path))
      entries.set(path, { hash, size: Number(size) });
  }
  const signals = {
    ios: /(?:^|\/)ios\/|\.(?:xcodeproj|xcworkspace)\//i,
    android:
      /(?:^|\/)android\/|(?:^|\/)(?:gradlew|(?:build|settings)\.gradle(?:\.kts)?|gradle\.properties)$/i,
  };
  const mobile = {
    ios: { paths: [] as string[], count: 0 },
    android: { paths: [] as string[], count: 0 },
  };
  for (const platform of ["ios", "android"] as const) {
    const paths = [...entries.keys()].filter((path) => signals[platform].test(path));
    mobile[platform] = { paths: paths.slice(0, 32), count: paths.length };
  }
  const platforms = (["ios", "android"] as const).filter((platform) => mobile[platform].count > 0);
  const candidates = [...entries].filter(([path]) =>
    /^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(path),
  );
  ok(candidates.length <= 200);
  const workflows = candidates.map(([path, { hash, size }]) => {
    const info = size <= 256 * 1024 ? inspectWorkflow(git("cat-file", "blob", hash)) : null;
    return { path, info, releaseInput: info?.releaseInput === true };
  });
  const config = input === undefined ? {} : object(input);
  ok(Object.keys(config).every((key) => ["ios", "android", "release"].includes(key)));
  const files: Record<string, string> = {};
  const verification: (Omit<Suite, "workflow"> & { path: string; workflow?: number })[] = [];
  for (const platform of ["ios", "android"] as const) {
    const selected = config[platform];
    if (selected === undefined) continue;
    const options = typeof selected === "string" ? { script: selected } : object(selected);
    const { script, paths: configuredPaths } = options;
    // The inventory cannot establish all shared application dependencies.
    const paths = configuredPaths ?? ["**"];
    ok(
      Array.isArray(paths) &&
        paths.length > 0 &&
        paths.length <= 32 &&
        paths.every(
          (path) =>
            typeof path === "string" &&
            path.length <= 200 &&
            /^[\w.*?/-]+$/.test(path) &&
            !path.startsWith("/") &&
            !path.split("/").includes(".."),
        ),
    );
    if (script === undefined) {
      const { workflow, path, jobs, dispatch = false } = options;
      const existing = workflows.find((item) => item.path === path)?.info;
      ok(
        positiveId(workflow) &&
          typeof path === "string" &&
          existing &&
          typeof dispatch === "boolean" &&
          Array.isArray(jobs) &&
          jobs.length > 0 &&
          jobs.length <= 20 &&
          jobs.every((job) => typeof job === "string" && job.trim() && job.length <= 100),
      );
      if (verification.some((suite) => suite.workflow === workflow))
        throw Error(
          "Use one adopted suite per workflow ID. Add both platforms to its jobs and paths.",
        );
      if (
        dispatch &&
        (!existing.candidateInput ||
          !(existing.requiredDispatchInputs ?? []).every((key) => key === "candidate_sha") ||
          !jobs.every((name) =>
            existing.jobs.some((job) => (job.name ?? job.id) === name && job.candidateMarker),
          ))
      ) {
        throw Error(
          "Dispatch requires candidate_sha as the only required input without a default, plus a revision marker in every selected job.",
        );
      }
      if (!dispatch && !existing.events.includes("pull_request"))
        throw Error("An observed verification workflow must run on pull_request.");
      verification.push({
        workflow,
        path,
        jobs,
        paths,
        evidence: true,
        ...(dispatch ? { dispatch: { inputs: {} } } : {}),
      });
      continue;
    }
    ok(
      typeof script === "string" && /^(?:[\w-]+\/)*[\w-]+\.sh$/.test(script) && entries.has(script),
    );
    const path = `.github/workflows/hexybot-${platform}.yml`;
    files[path] = simulator(platform, script);
    verification.push({
      path,
      jobs: [platform === "ios" ? "iOS simulator" : "Android emulator"],
      paths: [...new Set([...paths, script])],
      evidence: true,
      dispatch: { inputs: {} },
    });
  }
  let governance:
    | {
        repositoryId: number;
        operators: number[];
        release: {
          enabled: false;
          workflow: number;
          path: string;
          checks: { name: string; app: number }[];
        };
      }
    | undefined;
  if (config.release !== undefined) {
    const { repositoryId, operators, workflow, path, checks } = object(config.release);
    ok(
      positiveId(repositoryId) &&
        positiveId(workflow) &&
        Array.isArray(operators) &&
        operators.length > 0 &&
        operators.length <= 20 &&
        operators.every(positiveId) &&
        Array.isArray(checks) &&
        checks.length > 0 &&
        checks.length <= 20 &&
        typeof path === "string" &&
        /^\.github\/workflows\/[\w-]+\.ya?ml$/.test(path) &&
        workflows.some((item) => item.path === path && item.releaseInput),
    );
    const selectedChecks = checks.map((check) => {
      const { name, app } = object(check);
      ok(typeof name === "string" && name.trim() && name.length <= 120 && positiveId(app));
      return { name, app };
    });
    governance = {
      repositoryId,
      operators,
      release: { enabled: false, workflow, path, checks: selectedChecks },
    };
    ok(typeof governanceTemplate === "string" && governanceTemplate.length > 0);
    files[".github/workflows/hexybot-governance.yml"] = releaseWorkflow(governanceTemplate);
  }
  if (apply) {
    ok(git("rev-parse", "--verify", "HEAD^{commit}").trim() === head);
    ok(Object.keys(files).length > 0);
    for (const path of [".github", ".github/workflows"]) {
      const dir = join(root, path);
      if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir);
      ok(lstatSync(dir).isDirectory());
    }
    const lock = join(root, ".github", "hexybot-pipeline-bootstrap.lock");
    mkdirSync(lock);
    const created: string[] = [];
    try {
      for (const path of Object.keys(files)) {
        if (entries.has(path) || lstatSync(join(root, path), { throwIfNoEntry: false }))
          throw Error(`Workflow already exists: ${path}`);
      }
      for (const [path, contents] of Object.entries(files)) {
        const destination = join(root, path);
        const fd = openSync(destination, "wx");
        created.push(destination);
        try {
          writeFileSync(fd, contents);
        } finally {
          closeSync(fd);
        }
      }
      if (git("rev-parse", "--verify", "HEAD^{commit}").trim() !== head)
        throw Error("HEAD changed during setup. Review the new revision and retry.");
    } catch (error) {
      for (const path of created) unlinkSync(path);
      throw error;
    } finally {
      rmdirSync(lock);
    }
  }
  return { head, platforms, mobile, workflows, files, verification, governance };
}
