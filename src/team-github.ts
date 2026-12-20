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

    const maxPages = 10;
    const runs: Record<string, unknown>[] = [];
    let checksIncomplete = false;
    for (let page = 1; page <= maxPages; page++) {
      const checksData = record(
        await gh(`/repos/${owner}/${repo}/commits/${headSha}/check-runs?per_page=100&page=${page}`),
      );
      const batch = Array.isArray(checksData.check_runs) ? checksData.check_runs : [];
      for (const raw of batch) runs.push(record(raw));
      const total =
        typeof checksData.total_count === "number" ? checksData.total_count : runs.length;
      if (batch.length < 100 || runs.length >= total) break;
      if (page === maxPages) checksIncomplete = true;
    }

    let checks: GitHubPRStatus["checks"] = "pending";
    if (runs.length > 0) {
      let anyPending = false;
      let anyFailed = false;
      for (const run of runs) {
        if (run.status !== "completed") {
          anyPending = true;
        } else if (
          typeof run.conclusion === "string" &&
          !["success", "neutral", "skipped"].includes(run.conclusion)
        ) {
          anyFailed = true;
        }
      }
      checks = anyFailed ? "failed" : anyPending || checksIncomplete ? "pending" : "passed";
    }

    let reviewFindings = 0;
    try {
      const latestByReviewer = new Map<string, string>();
      for (let page = 1; page <= maxPages; page++) {
        const reviews = await gh(
          `/repos/${owner}/${repo}/pulls/${num}/reviews?per_page=100&page=${page}`,
        );
        if (!Array.isArray(reviews)) break;
        for (const r of reviews) {
          if (!r || typeof r !== "object" || Array.isArray(r)) continue;
          const rev = r as Record<string, unknown>;
          const revState = typeof rev.state === "string" ? rev.state : "";
          if (!["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(revState)) continue;
          const user =
            rev.user && typeof rev.user === "object" && !Array.isArray(rev.user)
              ? (rev.user as Record<string, unknown>)
              : undefined;
          const reviewerKey =
            typeof user?.id === "number"
              ? String(user.id)
              : typeof user?.login === "string" && user.login
                ? user.login
                : `anon_${latestByReviewer.size}`;
          latestByReviewer.set(reviewerKey, revState);
        }
        if (reviews.length < 100) break;
      }
      for (const revState of latestByReviewer.values()) {
        if (revState === "CHANGES_REQUESTED") reviewFindings++;
      }
    } catch {
      // Reviews endpoint is optional; preserve PR and check status.
    }

    return { state, checks, reviewFindings };
  };
}
