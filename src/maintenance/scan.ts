import { GitHubStatusError, object, requireValue as ok, positiveId, Rest } from "../github/rest.ts";

const levels = ["critical", "high", "medium", "low", "error", "warning", "note", "unknown"];
export async function scan(
  repo: string,
  branch: string,
  sha: string,
  token: string,
  request: typeof fetch = fetch,
) {
  ok(
    /^[-\w]+\/[-\w.]+$/.test(repo) &&
      !repo.includes("..") &&
      branch.length > 0 &&
      branch.length < 256 &&
      /^[a-f0-9]{40}$/.test(sha) &&
      token,
  );
  const api = new Rest(token, request);
  const root = `/repos/${repo}/code-scanning/`;
  const query = `ref=${encodeURIComponent(`refs/heads/${branch}`)}&per_page=100`;
  const alerts: { number: number; severity: string }[] = [];
  try {
    const analyses = await api.json(`${root}analyses?${query}`);
    ok(Array.isArray(analyses.data));
    const latest = new Map<string, boolean>();
    for (const raw of analyses.data) {
      const row = object(raw);
      const key = JSON.stringify([object(row.tool).name, row.category ?? row.analysis_key]);
      if (!latest.has(key)) latest.set(key, row.commit_sha === sha && !row.error);
    }
    const page = await api.json(`${root}alerts?state=open&${query}`);
    ok(Array.isArray(page.data));
    for (const raw of page.data) {
      const row = object(raw),
        rule = object(row.rule);
      ok(positiveId(row.number) && row.state === "open");
      const severity = rule.security_severity_level ?? rule.severity;
      alerts.push({
        number: row.number,
        severity: typeof severity === "string" && levels.includes(severity) ? severity : "unknown",
      });
    }
    alerts.sort(
      (a, b) => levels.indexOf(a.severity) - levels.indexOf(b.severity) || a.number - b.number,
    );
    const coverage = page.next
      ? "partial"
      : !latest.size
        ? "missing"
        : [...latest.values()].every(Boolean)
          ? "current"
          : "stale";
    return { coverage, alerts, analyses: latest.size, historyCapped: analyses.next };
  } catch (error) {
    if (error instanceof GitHubStatusError && [401, 403, 404, 409, 422].includes(error.status))
      return { coverage: "unavailable", alerts: [], analyses: 0, historyCapped: false };
    throw error;
  }
}
