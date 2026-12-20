import { checkPublication } from "../security-scan.ts";
import { github, type Repository } from "../sources/github.ts";
import { issueGuard, labels, stopLabel, watchLabel } from "./ownership.ts";
import { object, requireValue as ok, positiveId } from "./rest.ts";

const marker = /^<!-- hexybot-watch-v1 ([a-f0-9]{64}) (active|ask|released) -->/;
export async function watch(
  repo: Repository,
  paths: string[],
  token: string,
  request: typeof fetch = fetch,
  now = Date.now(),
  issueNumber?: number,
) {
  const api = github(repo, token, request);
  const target = await api.identity();
  // GitHub's filtered list can lag behind a label or assignment change.
  ok(issueNumber === undefined || positiveId(issueNumber));
  const issues =
    issueNumber !== undefined
      ? [await api.get(`/issues/${issueNumber}`)]
      : await api.get(`/issues?state=open&labels=${encodeURIComponent(watchLabel)}&per_page=100`);
  ok(Array.isArray(issues) && issues.length <= 100);
  let failures = 0;
  for (const value of issues) {
    try {
      const issue = object(value),
        number = issue.number;
      if (issue.pull_request) continue;
      ok(positiveId(number) && (issueNumber === undefined || issueNumber === number));
      if (
        issue.state !== "open" ||
        !labels(issue).includes(watchLabel) ||
        labels(issue).includes(stopLabel)
      )
        continue;
      const status = await issueGuard(repo, token, request, "watch", paths).inspect(issue, target);
      if (status.stop || !status.watch) continue;
      const comments = await api.get(`/issues/${number}/comments?per_page=100`);
      ok(Array.isArray(comments));
      const matches = comments
        .map(object)
        .filter(
          (c) =>
            object(c.user).login === "github-actions[bot]" &&
            object(c.user).type === "Bot" &&
            typeof c.body === "string" &&
            marker.test(c.body),
        );
      ok(matches.length <= 1);
      const last = matches[0];
      const previous = last && marker.exec(String(last.body));
      const idle =
        previous?.[1] === status.fingerprint &&
        now - Date.parse(String(last?.updated_at)) >= 86400000;
      const state = !status.active
        ? "released"
        : idle || (previous?.[1] === status.fingerprint && previous[2] === "ask")
          ? "ask"
          : "active";
      if (previous?.[1] === status.fingerprint && previous[2] === state) continue;
      const message =
        state === "released"
          ? "I no longer see active work. Do you still need a draft? I’ll stay paused until an owner takes over."
          : state === "ask"
            ? "I haven't seen the ownership or branch head change for a day. Is anyone still working on this?"
            : "I found other work on this issue, so I’ve paused drafting to avoid duplicating it.";
      const body = `<!-- hexybot-watch-v1 ${status.fingerprint} ${state} -->\n${message}\n\nKeep \`hexybot:watch\` to stay paused. Remove it after handoff or add \`hexybot:stop\` to stop tracking.`;
      const fresh = object(await api.get(`/issues/${number}`));
      if (
        fresh.state !== "open" ||
        fresh.number !== number ||
        fresh.pull_request ||
        !labels(fresh).includes(watchLabel) ||
        labels(fresh).includes(stopLabel)
      )
        continue;
      if (last) ok(positiveId(last.id));
      checkPublication(body, token);
      const path = last ? `/issues/comments/${last.id}` : `/issues/${number}/comments`;
      const response = await request(`https://api.github.com/repos/${repo.repo}${path}`, {
        method: last ? "PATCH" : "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ body }),
      });
      await response.body?.cancel();
      ok(response.ok);
    } catch {
      failures++;
    }
  }
  ok(failures === 0);
}
