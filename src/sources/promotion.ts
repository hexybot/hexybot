import { object, requireValue as ok, Rest } from "../github/rest.ts";

type Target = {
  repo: string;
  repoId: number;
  pr: number;
  sha: string;
  base: string;
  previousBase?: string[];
  branch: string;
  key: string;
  token: string;
  request: typeof fetch;
  authorize: () => Promise<void>;
  reviewOnReady?: boolean;
  beforeReady?: () => void;
};

export function promotionBase(pull: Record<string, unknown>, base: string, previous?: string[]) {
  if (previous === undefined) return pull.baseRefOid === base;
  return (
    (pull.baseRefOid === base || previous.some((value) => pull.baseRefOid === value)) &&
    object(object(pull.baseRef).target).oid === base
  );
}

// GitHub has no expected-head parameter for this mutation. Check the live
// node immediately before it and leave merging to repository protections.
export async function promote(target: Target) {
  const { repo, repoId, pr, sha, base, branch, key, token, request, authorize } = target;
  const api = new Rest(token, request);
  const [owner, name] = repo.split("/");
  await authorize();
  const result = object(
    (
      await api.json("/graphql", {
        query: `query($owner:String!,$name:String!,$pr:Int!){
      repository(owner:$owner,name:$name){databaseId isPrivate pullRequest(number:$pr){
        id state isDraft headRefOid baseRefOid baseRef{target{oid}} headRefName baseRefName headRepository{databaseId}
        reviewDecision reviewThreads(first:100){pageInfo{hasNextPage} nodes{isResolved}}
      }}
    }`,
        variables: { owner, name, pr },
      })
    ).data,
  );
  ok(!result.errors);
  const repository = object(object(result.data).repository);
  const pull = object(repository.pullRequest);
  const threads = object(pull.reviewThreads);
  const id = pull.id;
  ok(
    repository.databaseId === repoId &&
      repository.isPrivate === true &&
      typeof id === "string" &&
      id &&
      pull.state === "OPEN" &&
      pull.isDraft === true &&
      pull.headRefOid === sha &&
      promotionBase(pull, base, target.previousBase) &&
      pull.baseRefName === branch &&
      pull.headRefName === `hexybot/draft-${key.slice(0, 32)}` &&
      object(pull.headRepository).databaseId === repoId &&
      (pull.reviewDecision === null ||
        pull.reviewDecision === "APPROVED" ||
        (target.reviewOnReady === true && pull.reviewDecision === "REVIEW_REQUIRED")) &&
      object(threads.pageInfo).hasNextPage === false &&
      Array.isArray(threads.nodes) &&
      threads.nodes.every((t) => object(t).isResolved === true),
  );
  target.beforeReady?.();
  const updated = object(
    (
      await api.json("/graphql", {
        query: `mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){
      pullRequest{id headRefOid isDraft}
    }}`,
        variables: { id },
      })
    ).data,
  );
  ok(!updated.errors);
  const ready = object(object(object(updated.data).markPullRequestReadyForReview).pullRequest);
  ok(ready.id === id && ready.headRefOid === sha && ready.isDraft === false);
}

import type { Suite } from "./verification.ts";
export function promotionSuites(
  suites: Suite[],
  workflow: number,
  checks: string[],
  completion = false,
) {
  const gates = suites.filter((s) => !s.dispatch);
  const gate = gates[0];
  const dispatched = suites.filter((s) => s.dispatch);
  ok(
    gates.length === 1 &&
      gate &&
      gate.workflow === workflow &&
      gate.jobs.length === checks.length &&
      new Set(gate.jobs).size === checks.length &&
      gate.jobs.every((j) => checks.includes(j)) &&
      (dispatched.length || (completion && gate.evidence === true)) &&
      dispatched.every((s) => s.evidence === true),
  );
  return dispatched.length ? dispatched : gates;
}
