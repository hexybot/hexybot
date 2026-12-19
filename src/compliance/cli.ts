import { digest } from "../core.ts";
import { requireValue as ok, Rest } from "../github/rest.ts";
import { catalog, guidance, revision, today } from "./index.ts";
import { checkoutRoot, commit, ensureAuditCommit, localPolicy, scan } from "./local.ts";
import { checkpointRelease, releaseEvidence, validateJournalPath } from "./release.ts";
import { rules } from "./rules.ts";
import { trace } from "./trace.ts";

export async function compliance(args: string[]) {
  const [mode, file, id, ...rest] = args;
  function output(data: unknown, status = 0) {
    console.log(JSON.stringify(data));
    return status;
  }
  if (mode === "list" && args.length === 1)
    return output({ revision, catalog, rules: rules.map(({ pattern, ...rule }) => rule) });
  if (mode === "release" || mode === "gate" || mode === "release-gate") {
    const releaseGate = mode === "release-gate";
    ok(
      file &&
        id &&
        rest.every(Boolean) &&
        (!rest.length ||
          (mode !== "gate" && rest.length === 2) ||
          (mode === "release" && rest.length === 4)),
    );
    const base = commit(file),
      head = commit(id);
    ok(base && head);
    const policy = localPolicy(base);
    if ((releaseGate || rest.length) && !policy?.release)
      return output({ enabled: false, hold: true }, 1);
    if (!policy) return output({ enabled: false }, mode === "gate" ? 1 : 0);
    const { delta, evidence, validRepositoryId } = await import("./history.ts");
    if (rest[1] && rest[2] && rest[3]) {
      ok(validRepositoryId(rest[3]));
      validateJournalPath(rest[2], rest[1]);
    }
    const release = mode === "gate" ? undefined : policy.release;
    const links = release && trace(release);
    const date = today();
    const prior = scan(policy, base, date, links?.base);
    const report = scan(policy, head, date, links?.head);
    const changes = delta(evidence(report), evidence(prior));
    const evidenceReport =
      release &&
      links &&
      releaseEvidence(release, links, head, prior.coverage.partial, rest[0], rest[1]);
    const invalidInputs = evidenceReport?.trust?.status === "invalid";
    const partial =
      prior.coverage.partial || report.coverage.partial || evidenceReport?.complete === false;
    const blocking = report.findings.filter(
      (f) =>
        f.severity === "high" &&
        f.status !== "excepted" &&
        (changes.new.includes(f.fingerprint) || f.status === "expired"),
    );
    const hold =
      (!!release && partial) || (policy.review.mode === "gate" && (partial || blocking.length > 0));
    if (mode === "gate" || releaseGate) {
      return output(
        {
          enabled: true,
          hold,
          releaseEvidence: evidenceReport && {
            complete: evidenceReport.complete,
            coverage: evidenceReport.coverage,
          },
          coverage: report.coverage,
          baseCoverage: prior.coverage,
          summary: report.summary,
          delta: { new: changes.new.length, resolved: changes.resolved.length },
        },
        invalidInputs ? 1 : partial ? 3 : hold ? 2 : 0,
      );
    }
    const checkpoint =
      evidenceReport && !invalidInputs && rest[2] && rest[3] && rest[1]
        ? await checkpointRelease(rest[2], rest[3], rest[1], evidenceReport, report, !hold).catch(
            () => ({
              status: "failed",
              recorded: false,
              fix: "Check the private journal, its permissions and available disk space. Retry to record this release.",
            }),
          )
        : undefined;
    const journalError = checkpoint && "status" in checkpoint ? checkpoint.status : undefined;
    return output(
      {
        ...report,
        base,
        delta: changes,
        baseCoverage: prior.coverage,
        hold: hold || !!journalError,
        releaseEvidence: evidenceReport && { ...evidenceReport, checkpoint },
      },
      invalidInputs || journalError === "failed" ? 1 : partial || journalError ? 3 : 0,
    );
  }
  if (mode === "status-sync") {
    const [repo, scope] = rest;
    ok(file && id && repo && scope && rest.length === 2);
    if (process.env.HEXYBOT_COMPLIANCE !== "true") return output({ status: "disabled" });
    const token = process.env.GH_TOKEN;
    ok(token);
    validateJournalPath(file, checkoutRoot());
    const { syncStatus } = await import("./status.ts");
    const restApi = new Rest(token, fetch);
    const result = await syncStatus(
      { file, id, repo, scope, enabled: true },
      {
        read: async (path) => (await restApi.json(path)).data,
        policy: (sha) => {
          ensureAuditCommit(sha);
          return localPolicy(sha);
        },
        scan: (sha, policy) => {
          ensureAuditCommit(sha);
          return scan(policy, sha);
        },
      },
    );
    return output(
      result,
      result.status === "partial" || result.status === "stale"
        ? 3
        : result.status === "error"
          ? 1
          : 0,
    );
  }
  if (mode === "scan" || mode === "plan" || (mode === "audit" && args.length === 1)) {
    ok(args.length === 1);
    const sha = commit();
    ok(sha);
    const policy = localPolicy(sha);
    if (!policy) return output({ enabled: false });
    if (mode === "plan")
      return output(
        policy.review.featureRequests
          ? { commit: sha, guidance: guidance(policy.frameworks) }
          : { enabled: false },
      );
    const report = scan(policy, sha);
    return output(report, report.coverage.partial ? 3 : 0);
  }
  ok(file && id);
  const { journal, delta, evidence } = await import("./history.ts");
  if (
    mode === "portfolio" ||
    mode === "history" ||
    mode === "release-history" ||
    mode === "status"
  ) {
    ok(mode === "portfolio" || !rest.length);
    const log = journal(file, [id, ...rest], false);
    try {
      if (mode === "status") return output(log.statuses(id));
      if (mode === "release-history") return output(log.releaseHistory(id));
      return output(mode === "portfolio" ? log.portfolio() : log.history(id));
    } finally {
      log.close();
    }
  }
  ok((mode === "record" || mode === "due" || mode === "audit") && !rest.length);
  if (mode === "audit") validateJournalPath(file, checkoutRoot());
  const sha = commit();
  ok(sha);
  const policy = localPolicy(sha);
  if (!policy || (mode === "due" && policy.review.scheduledAudit === "off"))
    return output({ enabled: false, due: false });
  const log = journal(file, [id], true);
  try {
    const version = log.version(id);
    const history = log.history(id);
    const latest = history[0];
    if (
      mode === "due" &&
      latest &&
      !latest.coverage.partial &&
      latest.policyDigest === digest(policy) &&
      latest.revision === revision
    ) {
      const days = policy.review.scheduledAudit === "weekly" ? 7 : 1;
      if (Date.now() - Date.parse(latest.at) < days * 86400000) return output({ due: false });
    }
    const report = scan(policy, sha);
    const previous = history.find((r) => r.scope === report.scope && !r.coverage.partial);
    if (commit() !== sha || !log.record(id, report, version))
      return output(
        {
          recorded: false,
          retry:
            "Repository or journal changed during the scan. Retry with the current default branch.",
        },
        3,
      );
    return output(
      {
        ...report,
        id,
        due: mode === "due" ? true : undefined,
        delta: delta(evidence(report), previous),
      },
      report.coverage.partial ? 3 : 0,
    );
  } finally {
    log.close();
  }
}
