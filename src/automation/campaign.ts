import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest, instructionOverride, protectedPath, riskyText } from "../core.ts";
import { type Verify, verify } from "../drafts/sandbox.ts";
import { isLock } from "../drafts/solver.ts";
import {
  materialize,
  maxFiles,
  safePath,
  secretPath,
  shaPattern,
  sourceText,
} from "../drafts/tree.ts";
import { checkCredentials, prepareDraft } from "../drafts/workflow.ts";
import { object, requireValue as ok, positiveId, Rest, sameName } from "../github/rest.ts";
import type { Engine } from "../review.ts";

function record(value: unknown, keys: string) {
  const row = object(value);
  ok(Object.keys(row).every((k) => keys.split(" ").includes(k)));
  return row;
}
function text(value: unknown) {
  ok(
    typeof value === "string" &&
      value.trim() &&
      value.length <= 1500 &&
      !riskyText.test(value) &&
      !instructionOverride(value),
  );
  return value;
}
function command(value: unknown) {
  ok(
    Array.isArray(value) &&
      value.length > 0 &&
      value.length <= 32 &&
      value.every(
        (a) =>
          typeof a === "string" &&
          a.length &&
          a.length <= 1024 &&
          !a.includes("\0") &&
          !riskyText.test(a),
      ),
  );
  return value as string[];
}
function suite(value: unknown) {
  const { image, check } = object(value);
  ok(typeof image === "string" && /^[a-z0-9][\w./:-]*@sha256:[a-f0-9]{64}$/.test(image));
  return { image, check: command(check) };
}
function paths(value: unknown) {
  ok(
    Array.isArray(value) &&
      value.length &&
      value.length <= maxFiles &&
      new Set(value).size === value.length,
  );
  return value.map((p) => {
    safePath(p);
    ok(!secretPath(p) && !protectedPath(p) && !p.startsWith(".github/"));
    return p;
  });
}
export function planFor(raw: unknown) {
  const {
    owner,
    installation,
    actor,
    actorId,
    maxCalls,
    goal,
    integration,
    repositories,
    visibility = "private",
  } = record(
    raw,
    "owner installation actor actorId maxCalls goal integration repositories visibility",
  );
  ok(
    (visibility === "private" || visibility === "public") &&
      positiveId(owner) &&
      positiveId(installation) &&
      positiveId(actorId) &&
      positiveId(maxCalls) &&
      typeof actor === "string" &&
      /^[a-z0-9-]{1,39}$/i.test(actor) &&
      Array.isArray(repositories) &&
      repositories.length,
  );
  const seen = new Set<number>(),
    names = new Set<string>();
  let calls = 0;
  const members = repositories.map((value) => {
    const item = record(
      value,
      "repo id base goal kind image check checks probe groups solver imports context create remove build revisions",
    );
    const {
      repo,
      id,
      base,
      kind = "change",
      groups,
      checks = [],
      imports = [],
      revisions = 0,
    } = item;
    ok(
      typeof repo === "string" &&
        /^[\w-]+\/[\w.-]+$/.test(repo) &&
        !repo.endsWith("/..") &&
        !repo.endsWith("/.") &&
        !names.has(repo.toLowerCase()) &&
        positiveId(id) &&
        !seen.has(id) &&
        typeof base === "string" &&
        shaPattern.test(base),
    );
    ok(
      (kind === "security" || kind === "dependencies" || kind === "change") &&
        Array.isArray(groups) &&
        groups.length &&
        Array.isArray(checks) &&
        checks.length <= 3 &&
        Array.isArray(imports) &&
        typeof revisions === "number" &&
        Number.isInteger(revisions) &&
        revisions >= 0 &&
        revisions <= 2,
    );
    const batches = groups.map((g) => {
      const batch = paths(g);
      ok(batch.length <= 20 && !batch.some(isLock));
      return batch;
    });
    const solver = item.solver === undefined ? undefined : record(item.solver, "command locks");
    const resolver = solver
      ? { command: command(solver.command), locks: paths(solver.locks) }
      : undefined;
    ok(!resolver || resolver.locks.every(isLock));
    const targets = paths([...batches.flat(), ...(resolver?.locks ?? [])]);
    const create = item.create === undefined ? [] : paths(item.create);
    const remove = item.remove === undefined ? [] : paths(item.remove);
    ok(
      [...create, ...remove].every((p) => targets.includes(p) && !isLock(p)) &&
        !create.some((p) => remove.includes(p)),
    );
    const build = item.build === undefined ? undefined : paths(item.build);
    ok(!build || (!create.length && !remove.length && targets.every((p) => build.includes(p))));
    const links = imports.map((entry) => {
      const ref = record(entry, "id paths");
      ok(positiveId(ref.id) && seen.has(ref.id));
      return { id: ref.id, paths: paths(ref.paths) };
    });
    const probe = item.probe === undefined ? undefined : command(item.probe);
    ok(kind !== "security" || (visibility === "private" && probe));
    calls += batches.length * (1 + revisions);
    seen.add(id);
    names.add(repo.toLowerCase());
    return {
      id,
      repo,
      base,
      goal: text(item.goal),
      kind,
      groups: batches,
      targets,
      ...suite(item),
      checks: checks.map(command),
      imports: links,
      revisions,
      probe,
      solver: resolver,
      build,
      create,
      remove,
      context: item.context === undefined ? undefined : paths(item.context),
    };
  });
  ok(calls <= maxCalls);
  const policy = record(integration, "image check staged");
  const steps = policy.staged === undefined ? undefined : record(policy.staged, "forward rollback");
  const staged = steps
    ? { forward: command(steps.forward), rollback: command(steps.rollback) }
    : undefined;
  if (staged) ok(members.length >= 2);
  return {
    owner,
    visibility,
    installation,
    actor,
    actorId,
    maxCalls,
    goal: text(goal),
    integration: { ...suite(policy), staged },
    repositories: members,
  };
}
type Plan = ReturnType<typeof planFor>;
type Member = Plan["repositories"][number];
type Prepared = Awaited<ReturnType<typeof prepareDraft>>;
type Stage = Omit<Prepared, "baseline"> & Partial<Pick<Prepared, "baseline">>;
type Shared = { id: number; tree: string; files: { path: string; content: string }[] }[];
type Adapters = {
  authorize: (item: Member) => Promise<void>;
  stage: (item: Member, imports: Shared) => Promise<Stage>;
  verify: Verify;
};
export async function campaign(
  plan: Plan,
  deps: Adapters,
  release = false,
  signal = AbortSignal.timeout(3600000),
  expected?: string,
) {
  const stages = new Map<number, Stage>();
  const fresh = async () => {
    for (const member of plan.repositories) {
      signal.throwIfAborted();
      await deps.authorize(member);
    }
  };
  await fresh();
  for (const item of plan.repositories) {
    const imports = item.imports.map((ref) => {
      const upstream = stages.get(ref.id);
      ok(upstream);
      return {
        id: ref.id,
        tree: upstream.tree,
        files: ref.paths.map((path) => {
          const file = upstream.files.get(path);
          ok(file && !file.excluded && file.mode === "100644" && file.bytes.length <= 32768);
          return { path, content: checkCredentials(sourceText(file.bytes), "") };
        }),
      };
    });
    ok(Buffer.byteLength(JSON.stringify(imports)) <= 48000);
    for (const ref of item.imports) {
      const upstream = plan.repositories.find((r) => r.id === ref.id);
      ok(upstream);
      await deps.authorize(upstream);
    }
    signal.throwIfAborted();
    stages.set(item.id, await deps.stage(item, imports));
  }
  await fresh();
  const { image, check, staged } = plan.integration;
  const count = plan.repositories.length;
  async function verifyPrefix(size: number, command: string[]) {
    signal.throwIfAborted();
    const dir = await mkdtemp(join(await realpath(tmpdir()), "hexy-campaign-"));
    try {
      const root = join(dir, "repos");
      await mkdir(root);
      let index = 0;
      for (const [id, stage] of stages) {
        const files = index++ < size ? stage.files : stage.baseline;
        ok(files);
        await materialize(join(root, String(id)), files.values());
      }
      await deps.verify(root, image, command, signal);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  if (staged) for (let size = 1; size < count; size++) await verifyPrefix(size, staged.forward);
  await verifyPrefix(count, check);
  if (staged)
    for (let size = count - 1; size >= 0; size--) await verifyPrefix(size, staged.rollback);
  await fresh();
  const receipt = plan.repositories.map((item) => ({
    repo: item.repo,
    tree: stages.get(item.id)?.tree,
  }));
  if (release) ok(expected && digest(receipt) === expected);
  const results = [];
  for (const member of plan.repositories) {
    const stage = stages.get(member.id);
    ok(stage);
    if (release) await fresh();
    results.push({
      repo: member.repo,
      ...(release ? await stage.publish() : { tree: stage.tree }),
    });
  }
  return results;
}
export type Access = { read: string; write?: string; engine: Engine };
export async function runCampaign(
  raw: unknown,
  access: (id: number) => Access,
  approval: () => string,
  request: typeof fetch = fetch,
  verifyTree: Verify = verify,
) {
  const plan = planFor(raw);
  const signature = digest(raw);
  const mode = approval();
  const prefix = `release:${signature}:`;
  ok(
    mode === `verify:${signature}` ||
      (mode.startsWith(prefix) && /^[a-f0-9]{64}$/.test(mode.slice(prefix.length))),
  );
  const release = mode.startsWith(prefix);
  const signal = AbortSignal.timeout(3600000);
  let calls = 0;
  const authorize = async (item: Member) => {
    signal.throwIfAborted();
    ok(approval() === mode);
    const api = new Rest(access(item.id).read, request);
    const get = async (path: string) => object((await api.json(`/repos/${item.repo}${path}`)).data);
    const repo = await get("");
    ok(
      repo.id === item.id &&
        sameName(repo.full_name, item.repo) &&
        object(repo.owner).id === plan.owner &&
        repo.private === (plan.visibility === "private") &&
        repo.visibility === plan.visibility &&
        repo.archived === false &&
        repo.disabled === false &&
        typeof repo.default_branch === "string",
    );
    const actor = await get(`/collaborators/${plan.actor}/permission`);
    ok(
      object(actor.user).id === plan.actorId &&
        object(actor.user).type === "User" &&
        ["write", "admin", "maintain"].includes(String(actor.permission)),
    );
    ok((await get(`/commits/${encodeURIComponent(repo.default_branch)}`)).sha === item.base);
    ok(!release || access(item.id).write);
  };
  return campaign(
    plan,
    {
      authorize,
      verify: verifyTree,
      stage: async (item, imports) => {
        const account = access(item.id);
        return prepareDraft(
          {
            repo: item.repo,
            base: item.base,
            taskId: digest([signature, item.id]).slice(0, 32),
            goal: `${plan.goal}\n${item.goal}`,
            paths: item.targets,
            batches: item.groups,
            solver: item.solver,
            buildPaths: item.build,
            contextPaths: item.context,
            createPaths: item.create,
            deletePaths: item.remove.length ? item.remove : undefined,
            supplemental: imports.length ? JSON.stringify(imports) : undefined,
            image: item.image,
            check: item.check,
            additionalChecks: item.checks,
            regression: item.probe,
            revisions: item.revisions,
            buildRepair: true,
            engine: async (system, data, abort) => {
              ok(++calls <= plan.maxCalls);
              await authorize(item);
              if (account.write) checkCredentials(data, account.write);
              return account.engine(system, data, abort);
            },
            authorize: () => authorize(item),
            signal,
            token: release ? (account.write ?? "") : account.read,
            request,
          },
          verifyTree,
        );
      },
    },
    release,
    signal,
    release ? mode.slice(prefix.length) : undefined,
  );
}
