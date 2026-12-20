import type { DatabaseSync } from "node:sqlite";
import { policy } from "./automation/policy.ts";
import { object, requireValue as ok, positiveId, Rest } from "./github/rest.ts";
import { remedy } from "./remediation.ts";

type Input = Parameters<typeof remedy>[0];
type Target = Pick<Input, "repo" | "repoId" | "head" | "pr" | "branch"> & { installation: number };
export type InboxRepair = {
  policy: unknown;
  workflow?: number;
  rounds: number;
  authorize: (target: Target) => Promise<void>;
  execute: Input["execute"];
};

export async function repairPull(
  db: DatabaseSync,
  hook: InboxRepair,
  scope: Pick<
    Input,
    "repo" | "repoId" | "branch" | "author" | "reviewers" | "pr" | "head" | "readToken" | "request"
  > & { installation: number },
  suite?: number,
) {
  const { repo, repoId, installation, pr, head } = scope;
  const { tenant } = policy(hook.policy);
  ok(tenant === `${installation}/${repoId}`);
  const key = [tenant, pr, head] as const;
  db.exec(
    "CREATE TABLE IF NOT EXISTS pull_repairs(tenant TEXT,pr INTEGER,head TEXT,PRIMARY KEY(tenant,pr,head))",
  );
  if (db.prepare("SELECT 1 FROM pull_repairs WHERE tenant=? AND pr=? AND head=?").get(...key))
    return "held";
  let ci: Input["ci"];
  if (suite !== undefined) {
    const workflow = hook.workflow;
    if (!positiveId(workflow) || !positiveId(suite)) return "skipped";
    const api = new Rest(scope.readToken, scope.request ?? fetch);
    const page = await api.json(
      `/repos/${repo}/actions/workflows/${workflow}/runs?event=pull_request&head_sha=${head}&check_suite_id=${suite}`,
    );
    const data = object(page.data),
      runs = data.workflow_runs;
    if (page.next || data.total_count !== 1 || !Array.isArray(runs) || runs.length !== 1)
      return "skipped";
    const run = object(runs[0]);
    if (run.check_suite_id !== suite || !positiveId(run.id) || !positiveId(run.run_attempt))
      return "skipped";
    ci = { workflow, run: run.id, attempt: run.run_attempt, suite };
  }
  let status = "skipped";
  await remedy({
    ...scope,
    actor: "",
    goal: "",
    update: true,
    policy: hook.policy,
    rounds: hook.rounds,
    ci,
    execute: async (options) => {
      const branch = options.parent?.branch;
      ok(branch);
      const authorize = async () => {
        await hook.authorize({ repo, repoId, installation, pr, head, branch });
        await options.authorize();
      };
      await authorize();
      // An interrupted executor may already have pushed. Never spend twice on this head.
      ok(!db.isTransaction);
      if (!db.prepare("INSERT OR IGNORE INTO pull_repairs VALUES(?,?,?)").run(...key).changes) {
        status = "held";
        return "";
      }
      const url = await hook.execute({ ...options, authorize });
      status = "executed";
      return url;
    },
  });
  return status;
}
