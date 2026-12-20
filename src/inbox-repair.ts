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
  failedBeforePublish?: () => boolean;
};

export class UncertainRepair extends Error {
  readonly head: string;
  constructor(head: string, cause: unknown) {
    super("Check the draft before retrying.", { cause });
    this.head = head;
  }
}

export async function repairPull(
  db: DatabaseSync,
  hook: InboxRepair,
  scope: Pick<
    Input,
    "repo" | "repoId" | "branch" | "author" | "reviewers" | "pr" | "head" | "readToken" | "request"
  > & { installation: number },
  suites?: number[],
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
  if (suites !== undefined) {
    const workflow = hook.workflow;
    if (!positiveId(workflow) || !suites.length) return "skipped";
    const api = new Rest(scope.readToken, scope.request ?? fetch);
    const page = await api.json(
      `/repos/${repo}/actions/workflows/${workflow}/runs?event=pull_request&head_sha=${head}&per_page=100`,
    );
    const data = object(page.data),
      runs = data.workflow_runs;
    if (page.next || !Array.isArray(runs) || data.total_count !== runs.length) return "ambiguous";
    const matches = runs
      .map(object)
      .filter((run) => positiveId(run.check_suite_id) && suites.includes(run.check_suite_id));
    if (!matches.length) return "skipped";
    const id = matches[0]?.id;
    const suite = matches[0]?.check_suite_id;
    if (!positiveId(suite) || !positiveId(id)) return "ambiguous";
    let attempt = 0;
    for (const run of matches) {
      if (run.check_suite_id !== suite || run.id !== id || !positiveId(run.run_attempt))
        return "ambiguous";
      attempt = Math.max(attempt, run.run_attempt);
    }
    // remedy rechecks the latest attempt and its conclusion directly on GitHub.
    ci = { workflow, run: id, attempt, suite };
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
      try {
        const url = await hook.execute({ ...options, authorize });
        status = "executed";
        return url;
      } catch (error) {
        if (hook.failedBeforePublish?.()) {
          // Allow one new authorized attempt on this exact head. An interrupted
          // process or a failure after publication starts keeps the reservation.
          db.exec(
            "CREATE TABLE IF NOT EXISTS pull_retries(tenant TEXT,pr INTEGER,head TEXT,PRIMARY KEY(tenant,pr,head))",
          );
          if (db.prepare("INSERT OR IGNORE INTO pull_retries VALUES(?,?,?)").run(...key).changes) {
            ok(
              db.prepare("DELETE FROM pull_repairs WHERE tenant=? AND pr=? AND head=?").run(...key)
                .changes,
            );
            status = "retryable";
          } else status = "held";
          return "";
        }
        throw new UncertainRepair(head, error);
      }
    },
  });
  return status;
}
