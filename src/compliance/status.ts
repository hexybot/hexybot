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
  class ReadUnavailable extends Error {}
  let bound = false;
  async function read(path: string) {
    try {
      return await deps.read(path);
    } catch {
      throw new ReadUnavailable();
    }
  }

  async function current() {
    const metadata = object(await read(prefix));
    ok(
      positiveId(metadata.id) &&
        positiveId(object(metadata.owner).id) &&
        `${object(metadata.owner).id}/${metadata.id}` === id &&
        typeof metadata.default_branch === "string",
    );
    bound = true;
    const branch = metadata.default_branch;
    const segments = branch.split("/");
    ok(segments.every((segment) => segment && segment !== "." && segment !== ".."));
    const ref = segments.map(encodeURIComponent).join("/");
    let head: string | undefined;
    if (number !== undefined) {
      const pr = object(await read(`${prefix}/pulls/${number}`));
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
    const branchRef = object(await read(`${prefix}/git/ref/heads/${ref}`));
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

  async function refresh() {
    try {
      return await current();
    } catch (error) {
      if (!(error instanceof ReadUnavailable)) throw error;
      return "unavailable" as const;
    }
  }

  function failedRead(known?: { base: string; head: string }, policy?: Policy) {
    const result = { scope, status: "error" as const };
    // Only update after GitHub has bound this run to the journal's numeric ID.
    if (!bound || (!policy && !existsSync(file))) return result;
    const log = journal(file, [id], true);
    try {
      const prior = log.statuses(id).find((row) => row.scope === scope);
      const refs = known ?? prior;
      if (refs && (policy || prior))
        log.saveStatus(id, {
          ...result,
          base: refs.base,
          head: refs.head,
          at: new Date().toISOString(),
          revision,
          policyDigest: policy && digest(policy),
        });
    } finally {
      log.close();
    }
    return result;
  }

  async function confirmRemoval(known?: { base: string; head: string }, policy?: Policy) {
    const again = await refresh();
    if (again === "unavailable") return failedRead(known, policy);
    return again ? { scope, status: "stale" } : remove("removed");
  }

  const target = await refresh();
  if (target === "unavailable") return failedRead();
  if (!target) return confirmRemoval();

  let policy: Policy | undefined, report: Scan | undefined;
  let failed = false;
  try {
    policy = deps.policy(target.base);
    if (policy) report = deps.scan(target.head, policy);
  } catch {
    // Store only the outcome. Errors can contain paths or source material.
    failed = true;
  }
  const live = await refresh();
  if (live === "unavailable") return failedRead(target, policy);
  if (!live) return confirmRemoval(target, policy);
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
