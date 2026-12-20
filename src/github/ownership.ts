import { json } from "../connectors/http.ts";
import { digest } from "../core.ts";
import { github, type Repository } from "../sources/github.ts";
import { isDraftMessage } from "./repository-style.ts";
import { object, requireValue as ok, positiveId, sameName } from "./rest.ts";
import { scanWork } from "./work.ts";

export const issueTypes: readonly string[] = ["bug", "enhancement", "question"];
export const watchLabel = "hexybot:watch",
  stopLabel = "hexybot:stop";
export class OwnershipHold extends Error {
  constructor() {
    super("Draft deferred for ownership review.");
  }
}
export function labels(issue: Record<string, unknown>) {
  ok(Array.isArray(issue.labels));
  return issue.labels.map((label) => {
    const name = object(label).name;
    ok(typeof name === "string");
    return name.toLowerCase();
  });
}
async function linked(repo: Repository, number: number, token: string, request: typeof fetch) {
  const [owner, name] = repo.repo.split("/");
  const response = await request("https://api.github.com/graphql", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      query: `query Work($owner:String!,$name:String!,$number:Int!){
      repository(owner:$owner,name:$name){databaseId issue(number:$number){number
        closedByPullRequestsReferences(first:20){pageInfo{hasNextPage} nodes{number repository{databaseId}}}
      }}
    }`,
      variables: { owner, name, number },
    }),
  });
  ok(response.ok);
  const result = object(await json(response));
  ok(!result.errors);
  const repository = object(object(result.data).repository),
    issue = object(repository.issue);
  const page = object(issue.closedByPullRequestsReferences);
  ok(
    repository.databaseId === repo.repoId &&
      issue.number === number &&
      object(page.pageInfo).hasNextPage === false &&
      Array.isArray(page.nodes),
  );
  return page.nodes.map((raw) => {
    const pr = object(raw);
    ok(positiveId(pr.number) && positiveId(object(pr.repository).databaseId));
    return object(pr.repository).databaseId === repo.repoId ? pr.number : null;
  });
}

export function issueGuard(
  repo: Repository,
  token: string,
  request: typeof fetch,
  taskId: string,
  paths: string[],
  owners?: number[],
) {
  const api = github(repo, token, request);
  const own = `hexybot/draft-${taskId}`;
  let expected: string | undefined;
  async function inspect(issue: Record<string, unknown>, target: { branch: string; head: string }) {
    const number = issue.number;
    ok(
      positiveId(number) &&
        issue.state === "open" &&
        !issue.pull_request &&
        Array.isArray(issue.assignees),
    );
    const names = labels(issue);
    if (names.includes(stopLabel))
      return { stop: true, watch: false, active: true, fingerprint: "stop" };
    const links = await linked(repo, number, token, request);
    const resume = async (commit: string) => {
      const row = object(await api.get(`/git/commits/${commit}`));
      if (
        row.sha !== commit ||
        !Array.isArray(row.parents) ||
        row.parents.length !== 1 ||
        object(row.parents[0]).sha !== target.head ||
        ![`HexyBot draft for #${number} (${taskId})`, `HexyBot draft ${taskId}`].some((marker) =>
          isDraftMessage(row.message, marker),
        )
      )
        return false;
      expected = commit;
      return true;
    };
    const scan = await scanWork({
      issueNumber: number,
      resume,
      get: api.get,
      read: api.get,
      repoId: repo.repoId,
      target,
      own,
      expected,
      paths,
      match: new RegExp(`(?:^|/)(?:issue[-_]|gh[-_]|#)?${number}(?:$|[-_/])`, "i"),
      previous: links.filter((n) => n !== null),
    });
    const assignees = issue.assignees.map((a) => {
      const id = object(a).id;
      ok(positiveId(id));
      return id;
    });
    const active =
      assignees.length > 0 || links.length > 0 || scan.active.length > 0 || scan.edited;
    return {
      active,
      watch: names.includes(watchLabel),
      stop: false,
      fingerprint: digest([assignees.sort(), links.sort(), scan.active.sort(), scan.edited]),
    };
  }
  return {
    inspect,
    receipt: (commit: string) => {
      expected = commit;
    },
    async check(
      issue: Record<string, unknown>,
      target: { branch: string; head: string },
      mark: () => Promise<void>,
    ) {
      const names = labels(issue);
      if (names.includes(stopLabel) || names.includes(watchLabel)) throw new OwnershipHold();
      const result = await inspect(issue, target);
      if (result.active && !result.stop && !result.watch) await mark();
      if (result.stop || result.watch || result.active) throw new OwnershipHold();
      // A label removal by a triager must never substitute for an owner handoff.
      if (owners) {
        ok(positiveId(issue.number));
        const events = await api.get(`/issues/${issue.number}/events?per_page=100`);
        ok(Array.isArray(events));
        const last = events
          .map(object)
          .reverse()
          .find(
            (e) =>
              (e.event === "unlabeled" || e.event === "labeled") &&
              String(object(e.label).name).toLowerCase() === watchLabel,
          );
        if (last) {
          const actor = object(last.actor);
          if (
            last.event !== "unlabeled" ||
            actor.type !== "User" ||
            !positiveId(actor.id) ||
            !owners.includes(actor.id)
          ) {
            await mark();
            throw new OwnershipHold();
          }
        }
      }
    },
  };
}
export async function markWatch(
  repo: Repository,
  number: number,
  token: string,
  request: typeof fetch,
) {
  ok(positiveId(number));
  const root = `https://api.github.com/repos/${repo.repo}`;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const result = await request(root, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  ok(result.ok);
  const fresh = object(await json(result));
  ok(fresh.id === repo.repoId && sameName(fresh.full_name, repo.repo));
  const response = await request(`${root}/issues/${number}/labels`, {
    method: "POST",
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ labels: [watchLabel] }),
  });
  ok(response.ok);
  const applied = await json(response);
  ok(Array.isArray(applied) && applied.some((r) => object(r).name === watchLabel));
}
