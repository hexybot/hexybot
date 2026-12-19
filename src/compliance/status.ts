import { existsSync } from "node:fs";
import { digest } from "../core.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import { journal, validRepositoryId } from "./history.ts";
import { type Policy, revision } from "./index.ts";
import type { Scan } from "./local.ts";

export type AuditStatus = {
  scope: string;
  base: string;
  head: string;
  at: string;
  revision: string;
  policyDigest?: string;
  status: "clear" | "findings" | "partial" | "error";
  coverage?: Scan["coverage"];
  summary?: Scan["summary"];
};

type Options = { file: string; id: string; repo: string; scope: string; enabled: boolean };
type Dependencies = {
  read(path: string): Promise<unknown>;
  policy(sha: string): Policy | undefined;
  scan(sha: string, policy: Policy): Scan;
};

function sha(value: unknown) {
  ok(typeof value === "string" && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(value));
  return value;
}

export async function syncStatus(options: Options, deps: Dependencies) {
  const { file, id, repo, enabled } = options;
  ok(validRepositoryId(id) && /^[\w.-]+\/[\w.-]+$/.test(repo));
  const number = options.scope === "default" ? undefined : Number(options.scope);
  ok(number === undefined || (positiveId(number) && String(number) === options.scope));
  const scope = number === undefined ? "default" : `pr:${number}`;
  if (!enabled) return { scope, status: "disabled" };

  const names = repo.split("/");
  ok(names.every((name) => name !== "." && name !== ".."));
  const prefix = "/repos/" + names.map(encodeURIComponent).join("/");
  async function current() {
    const metadata = object(await deps.read(prefix));
    ok(
      positiveId(metadata.id) &&
        positiveId(object(metadata.owner).id) &&
        `${object(metadata.owner).id}/${metadata.id}` === id &&
        typeof metadata.default_branch === "string",
    );
    const branch = metadata.default_branch;
    const segments = branch.split("/");
    ok(segments.every((segment) => segment && segment !== "." && segment !== ".."));
    const ref = segments.map(encodeURIComponent).join("/");
    let head: string | undefined;
    if (number !== undefined) {
      const pr = object(await deps.read(`${prefix}/pulls/${number}`));
      ok(pr.number === number && (pr.state === "open" || pr.state === "closed"));
      if (pr.state === "closed") return;
      const target = object(pr.base);
      const candidate = object(pr.head);
      if (
        target.ref !== branch ||
        object(target.repo).id !== metadata.id ||
        !candidate.repo ||
        object(candidate.repo).id !== metadata.id
      )
        return;
      head = sha(candidate.sha);
    }
    const branchRef = object(await deps.read(`${prefix}/git/ref/heads/${ref}`));
    ok(branchRef.ref === `refs/heads/${branch}`);
    const base = sha(object(branchRef.object).sha);
    return { branch, base, head: head ?? base };
  }

  function remove(status: "removed" | "disabled") {
    if (existsSync(file)) {
      const log = journal(file, [id], true);
      try {
        log.removeStatus(id, scope);
      } finally {
        log.close();
      }
    }
    return { scope, status };
  }

  const target = await current();
  if (!target) return (await current()) ? { scope, status: "stale" } : remove("removed");

  let policy: Policy | undefined, report: Scan | undefined;
  let failed = false;
  try {
    policy = deps.policy(target.base);
    if (policy) report = deps.scan(target.head, policy);
  } catch {
    // Store only the outcome. Errors can contain paths or source material.
    failed = true;
  }
  const live = await current();
  if (!live) return (await current()) ? { scope, status: "stale" } : remove("removed");
  if (live.branch !== target.branch || live.head !== target.head || live.base !== target.base)
    return { scope, status: "stale" };
  if (!failed && !policy) return remove("disabled");
  if (!policy && !existsSync(file)) return { scope, status: "error" };

  const result: AuditStatus = {
    base: target.base,
    head: target.head,
    scope,
    at: new Date().toISOString(),
    revision,
    policyDigest: policy && digest(policy),
    status: !report
      ? "error"
      : report.coverage.partial
        ? "partial"
        : report.summary.open
          ? "findings"
          : "clear",
    coverage: report?.coverage,
    summary: report?.summary,
  };
  const log = journal(file, [id], true);
  try {
    if (policy || log.statuses(id).some((row) => row.scope === scope)) log.saveStatus(id, result);
  } finally {
    log.close();
  }
  return result;
}
