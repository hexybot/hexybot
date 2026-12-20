import { json, record, send, string } from "./connectors/http.ts";
import { requireValue as ok } from "./github/rest.ts";

const prUrlPattern =
  /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9]\d*)$/;

export type GitHubPRStatus = {
  state: "open" | "closed" | "merged";
  checks: "passed" | "failed" | "pending";
  reviewFindings: number;
};

export function createGitHubPRInspector(token: string, request: typeof fetch = fetch) {
  ok(token.trim().length > 0 && token.length <= 4096);
  async function gh(path: string) {
    return json(
      await send(request, `https://api.github.com${path}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "hexybot-team-chat",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      }),
    );
  }

  return async (url: string): Promise<GitHubPRStatus | undefined> => {
    const m = prUrlPattern.exec(url.trim());
    if (!m) return undefined;
    const [, owner, repo, num] = m;
    const pr = record(await gh(`/repos/${owner}/${repo}/pulls/${num}`));
    const state: GitHubPRStatus["state"] =
      pr.merged_at !== null && pr.merged_at !== undefined
        ? "merged"
        : pr.state === "closed"
          ? "closed"
          : "open";
    const headSha = string(record(pr.head).sha);
    ok(/^[a-f0-9]{40,64}$/.test(headSha));

    const checksData = record(await gh(`/repos/${owner}/${repo}/commits/${headSha}/check-runs`));
    const runs = Array.isArray(checksData.check_runs) ? checksData.check_runs : [];
    let checks: GitHubPRStatus["checks"] = "pending";
    if (runs.length > 0) {
      let anyPending = false;
      let anyFailed = false;
      for (const raw of runs) {
        const run = record(raw);
        if (run.status !== "completed") {
          anyPending = true;
        } else if (
          typeof run.conclusion === "string" &&
          !["success", "neutral", "skipped"].includes(run.conclusion)
        ) {
          anyFailed = true;
        }
      }
      checks = anyFailed ? "failed" : anyPending ? "pending" : "passed";
    }

    let reviewFindings = 0;
    try {
      const reviews = await gh(`/repos/${owner}/${repo}/pulls/${num}/reviews`);
      if (Array.isArray(reviews)) {
        reviewFindings = reviews.filter(
          (r) =>
            r &&
            typeof r === "object" &&
            !Array.isArray(r) &&
            (r as Record<string, unknown>).state === "CHANGES_REQUESTED",
        ).length;
      }
    } catch {
      // Reviews endpoint is optional; preserve PR and check status.
    }

    return { state, checks, reviewFindings };
  };
}
