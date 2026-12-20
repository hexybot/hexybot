import { object, requireValue as ok, positiveId, Rest } from "../github/rest.ts";
import type { Formatter } from "./format.ts";
import { promotionBase } from "./promotion.ts";
import type { Rule } from "./select.ts";

export function authorizedTag(history: unknown, actors: string[], rule: Rule) {
  const { label, ignore, route, routes } = rule;
  const gates = new Set([label, ignore, route, ...(routes ?? [])]);
  const page = object(history);
  ok(object(page.pageInfo).hasNextPage === false && Array.isArray(page.nodes));
  const changes = page.nodes.map(object).filter((row) => {
    const labels = [row.addedLabelIds, row.removedLabelIds].flatMap((ids) => {
      if (ids == null) return [];
      ok(Array.isArray(ids));
      return ids;
    });
    return (
      labels.some((id) => gates.has(id)) ||
      row.fromAssigneeId != null ||
      row.toAssigneeId != null ||
      row.fromDelegate != null ||
      row.toDelegate != null ||
      row.fromTeamId != null ||
      row.toTeamId != null ||
      row.fromStateId != null ||
      row.archived != null ||
      row.trashed != null ||
      row.updatedDescription ||
      row.toTitle != null ||
      row.toProjectId != null ||
      row.fromProjectId != null ||
      row.toStateId != null
    );
  });
  const times = changes.map((row) => Date.parse(String(row.createdAt)));
  ok(times.every(Number.isFinite));
  const latest = changes.filter((_, i) => times[i] === Math.max(...times));
  const event = latest[0];
  if (
    latest.length !== 1 ||
    !event ||
    typeof event.actorId !== "string" ||
    !actors.includes(event.actorId) ||
    !Array.isArray(event.addedLabelIds) ||
    !event.addedLabelIds.includes(label)
  )
    return;
  return [event.actorId, event.createdAt];
}
type Target = {
  repo: string;
  repoId: number;
  pr: number;
  sha: string;
  base: string;
  branch: string;
  key: string;
  author: number;
};
type WriteTarget = Target & {
  previousBase?: string[];
  authorize: () => Promise<void>;
  token: string;
  request: typeof fetch;
};
async function readyPull(t: WriteTarget) {
  const api = new Rest(t.token, t.request);
  const [owner, name] = t.repo.split("/");
  const response = object(
    (
      await api.json("/graphql", {
        query: `query($owner:String!,$name:String!,$pr:Int!){
 repository(owner:$owner,name:$name){databaseId isPrivate pullRequest(number:$pr){
 id state isDraft headRefOid baseRefOid baseRef{target{oid}} baseRefName headRefName headRepository{databaseId}
 author{... on Bot{databaseId}} reviewDecision mergeStateStatus autoMergeRequest{enabledAt} isInMergeQueue
 reviewThreads(first:100){pageInfo{hasNextPage} nodes{isResolved}}
 }}}`,
        variables: { owner, name, pr: t.pr },
      })
    ).data,
  );
  ok(!response.errors);
  const repo = object(object(response.data).repository),
    p = object(repo.pullRequest);
  ok(
    repo.databaseId === t.repoId &&
      repo.isPrivate === true &&
      typeof p.id === "string" &&
      p.id &&
      p.state === "OPEN" &&
      p.isDraft === false &&
      p.headRefOid === t.sha &&
      promotionBase(p, t.base, t.previousBase) &&
      p.baseRefName === t.branch &&
      p.headRefName === "hexybot/draft-" + t.key.slice(0, 32) &&
      object(p.headRepository).databaseId === t.repoId &&
      positiveId(t.author) &&
      object(p.author).databaseId === t.author,
  );
  return { api, p };
}
export async function returnToDraft(t: WriteTarget) {
  await t.authorize();
  const { api, p } = await readyPull(t);
  const result = object(
    (
      await api.json("/graphql", {
        query: `mutation($id:ID!){convertPullRequestToDraft(input:{pullRequestId:$id}){pullRequest{id headRefOid isDraft}}}`,
        variables: { id: p.id },
      })
    ).data,
  );
  ok(!result.errors);
  const draft = object(object(object(result.data).convertPullRequestToDraft).pullRequest);
  ok(draft.id === p.id && draft.headRefOid === t.sha && draft.isDraft === true);
}
export async function mergeVerified(t: WriteTarget) {
  const { api, p } = await readyPull(t);
  const threads = object(p.reviewThreads);
  ok(
    (p.reviewDecision === null || p.reviewDecision === "APPROVED") &&
      p.mergeStateStatus === "CLEAN" &&
      p.autoMergeRequest === null &&
      p.isInMergeQueue === false &&
      object(threads.pageInfo).hasNextPage === false &&
      Array.isArray(threads.nodes) &&
      threads.nodes.every((n) => object(n).isResolved === true),
  );
  await t.authorize();
  const result = object(
    (
      await api.json("/graphql", {
        query: `mutation($id:ID!,$sha:GitObjectID!){
 mergePullRequest(input:{pullRequestId:$id,expectedHeadOid:$sha,mergeMethod:SQUASH}){pullRequest{merged headRefOid}}}`,
        variables: { id: p.id, sha: t.sha },
      })
    ).data,
  );
  ok(!result.errors);
  const merged = object(object(object(result.data).mergePullRequest).pullRequest);
  ok(merged.merged === true && merged.headRefOid === t.sha);
}
export async function confirmedMerge(
  t: Target & { tree: string },
  get: (path: string) => Promise<unknown>,
  tip: string,
) {
  const p = object(await get("/pulls/" + t.pr)),
    head = object(p.head),
    base = object(p.base),
    sha = p.merge_commit_sha;
  ok(
    p.number === t.pr &&
      p.state === "closed" &&
      p.merged === true &&
      object(p.user).type === "Bot" &&
      object(p.user).id === t.author &&
      head.sha === t.sha &&
      head.ref === "hexybot/draft-" + t.key.slice(0, 32) &&
      object(head.repo).id === t.repoId &&
      object(base.repo).id === t.repoId &&
      base.ref === t.branch &&
      typeof sha === "string" &&
      /^[a-f0-9]{40}$/.test(sha),
  );
  const commit = object(await get("/git/commits/" + sha));
  ok(
    commit.sha === sha &&
      object(commit.tree).sha === t.tree &&
      Array.isArray(commit.parents) &&
      commit.parents.length === 1 &&
      object(commit.parents[0]).sha === t.base,
  );
  if (tip !== sha) {
    const compare = object(await get("/compare/" + sha + "..." + tip));
    ok(compare.status === "ahead" && object(compare.merge_base_commit).sha === sha);
  }
  return sha;
}

import { gitHash, loadTree, maxFile, sourceText, treeHash } from "../drafts/tree.ts";

type MergedBlobPin = { commit: string; line: number; sha: string };

export type PnpmAdvance = {
  head: string;
  next: string;
  sourceCommits?: string[];
  disjointCommits?: string[];
  tooling?: { commit: string; paths: string[] }[];
  sharedLine?: {
    commit: string;
    path: string;
    line: number;
    suffixCommit?: string | string[];
    prefixCommits?: string[];
    mergedBlobs?: MergedBlobPin[];
  };
};

async function sharedBlob(
  get: (path: string) => Promise<unknown>,
  line: number,
  before: string,
  draft: string,
  after: string,
  direction: "prefix" | "suffix" | MergedBlobPin | undefined,
  prior?: Buffer,
) {
  const [original, candidate, updated] = await Promise.all(
    [before, draft, after].map(async (sha, i) => {
      if (i === 1 && prior) {
        ok(gitHash("blob", prior) === sha);
        return sourceText(prior).split("\n");
      }
      const blob = object(await get("/git/blobs/" + sha));
      ok(
        blob.sha === sha &&
          blob.encoding === "base64" &&
          typeof blob.content === "string" &&
          blob.content.length <= maxFile * 2,
      );
      const bytes = Buffer.from(blob.content, "base64");
      ok(bytes.length <= maxFile && gitHash("blob", bytes) === sha);
      return sourceText(bytes).split("\n");
    }),
  );
  ok(original && candidate && updated);
  const index = line - 1;
  const replacement = candidate[index];
  ok(typeof replacement === "string");
  ok(
    index >= 3 &&
      index + 3 < original.length &&
      candidate.length === original.length &&
      candidate[index] !== original[index] &&
      candidate.every((v, i) => i === index || v === original[i]),
  );
  const pin = typeof direction === "object" ? direction : undefined;
  const offset = pin
    ? pin.line - line
    : direction === "suffix"
      ? 0
      : updated.length - original.length;
  if (pin)
    ok(
      pin.line >= 4 &&
        pin.line + 3 <= updated.length &&
        original.slice(index - 3, index + 4).every((v, i) => updated[pin.line - 4 + i] === v),
    );
  else if (direction === "suffix")
    ok(original.slice(0, index + 4).every((v, i) => updated[i] === v));
  else
    ok(
      index + offset >= 3 &&
        original.slice(index - 3).every((v, i) => updated[index + offset - 3 + i] === v),
    );
  const context = original.slice(index - 3, index + 4).join("\n");
  for (const lines of [original, updated]) {
    const text = "\n" + lines.join("\n") + "\n",
      needle = "\n" + context + "\n";
    ok(text.indexOf(needle) === text.lastIndexOf(needle));
  }
  updated[index + offset] = replacement;
  const merged = Buffer.from(updated.join("\n"));
  ok(merged.length <= maxFile);
  const sha = gitHash("blob", merged);
  if (pin) ok(sha === pin.sha);
  return { sha, merged, line: line + offset };
}

export type WorkflowAdvance = {
  formatRepair?: Formatter;
  head: string;
  next: string;
  path: string;
  via?: string[];
  sourceChanges?: { commit: string; paths: string[] }[];
};

// The approved candidate stays immutable. Reconstruct the exact squash tree
// independently, without accepting a provider's synthetic merge result.
export async function workflowAdvance(
  pin: WorkflowAdvance,
  original: { head: string; base: string; tree: string },
  get: (path: string) => Promise<unknown>,
  pnpm?: PnpmAdvance,
) {
  const { head, next, path } = pin;
  ok(
    head === original.head &&
      [head, next, original.base, original.tree].every((x) => /^[a-f0-9]{40}$/.test(x)) &&
      /^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(path),
  );
  const via = pin.via === undefined ? [] : pin.via;
  ok(
    Array.isArray(via) &&
      via.length <= 4 &&
      via.every((x) => typeof x === "string" && /^[a-f0-9]{40}$/.test(x)),
  );
  const preflight = "scripts/maestro-seed-preflight.sh";
  const directions = new Map<string, "prefix" | "suffix" | MergedBlobPin>();
  const tooling = new Map<string, Set<string>>();
  const steps = [...via, next];
  if (pnpm !== undefined) {
    ok(pnpm?.head === head && typeof pnpm.next === "string" && /^[a-f0-9]{40}$/.test(pnpm.next));
    const commits = pnpm.sourceCommits === undefined ? [] : pnpm.sourceCommits;
    ok(
      Array.isArray(commits) &&
        commits.length <= (pnpm.sharedLine ? 5 : 4) &&
        commits.every((sha) => typeof sha === "string" && /^[a-f0-9]{40}$/.test(sha)),
    );
    if (pnpm.sharedLine !== undefined) {
      const pin = pnpm.sharedLine;
      ok(
        pin &&
          commits.length > 0 &&
          pin.commit === commits.at(-1) &&
          Number.isSafeInteger(pin.line) &&
          typeof pin.path === "string" &&
          /^src\/(?:[\w-]+\/)*[\w.-]+\.[jt]sx?$/.test(pin.path),
      );
    }
    const tail = pnpm.disjointCommits === undefined ? [] : pnpm.disjointCommits;
    ok(
      Array.isArray(tail) &&
        tail.length <= 24 &&
        tail.every((sha) => typeof sha === "string" && /^[a-f0-9]{40}$/.test(sha)),
    );
    if (pnpm.tooling !== undefined) {
      ok(Array.isArray(pnpm.tooling) && pnpm.tooling.length <= tail.length);
      for (const entry of pnpm.tooling) {
        ok(
          entry &&
            tail.includes(entry.commit) &&
            !tooling.has(entry.commit) &&
            Array.isArray(entry.paths) &&
            entry.paths.length > 0 &&
            entry.paths.length <= 128,
        );
        const names = new Set(entry.paths);
        ok(names.size === entry.paths.length && !names.has(path));
        tooling.set(entry.commit, names);
      }
    }
    if (pnpm.sharedLine) {
      const { prefixCommits, suffixCommit, path: sharedPath } = pnpm.sharedLine;
      for (const [direction, value] of [
        ["suffix", suffixCommit],
        ["prefix", prefixCommits],
      ] as const) {
        if (value === undefined) continue;
        const pins = direction === "suffix" && typeof value === "string" ? [value] : value;
        ok(Array.isArray(pins) && pins.length > 0 && pins.length <= tail.length);
        let previousIndex = -1;
        for (const commit of pins) {
          const index = tail.indexOf(commit);
          ok(
            index > previousIndex &&
              !directions.has(commit) &&
              tooling.get(commit)?.has(sharedPath),
          );
          directions.set(commit, direction);
          previousIndex = index;
        }
      }
      const blobs = pnpm.sharedLine.mergedBlobs;
      if (blobs !== undefined) {
        ok(Array.isArray(blobs) && blobs.length > 0 && blobs.length <= tail.length);
        let previousIndex = -1;
        for (const pin of blobs) {
          const index = tail.indexOf(pin?.commit);
          ok(
            index > previousIndex &&
              !directions.has(pin.commit) &&
              tooling.get(pin.commit)?.has(sharedPath) &&
              Number.isSafeInteger(pin.line) &&
              typeof pin.sha === "string" &&
              /^[0-9a-f]{40}$/.test(pin.sha),
          );
          directions.set(pin.commit, pin);
          previousIndex = index;
        }
      }
    }
    steps.push(pnpm.next, ...commits, ...tail);
  }
  ok(new Set([original.base, ...steps]).size === steps.length + 1);
  const changes = new Map<string, string[]>();
  if (pin.sourceChanges !== undefined) {
    ok(Array.isArray(pin.sourceChanges) && pin.sourceChanges.length <= via.length);
    for (const entry of pin.sourceChanges) {
      ok(
        via.includes(entry.commit) &&
          !changes.has(entry.commit) &&
          Array.isArray(entry.paths) &&
          entry.paths.length > 0 &&
          entry.paths.length <= 16 &&
          entry.paths.every(
            (p) => typeof p === "string" && /^src\/(?:[\w-]+\/)*[\w.-]+\.[jt]sx?$/.test(p),
          ),
      );
      changes.set(entry.commit, entry.paths);
    }
  }
  if (pnpm) changes.set(pnpm.next, ["pnpm-lock.yaml", "pnpm-workspace.yaml"]);
  const prior = object(await get("/git/commits/" + original.base));
  const before = object(prior.tree).sha;
  ok(prior.sha === original.base && typeof before === "string" && /^[a-f0-9]{40}$/.test(before));
  const old = await loadTree(get, before, [path]);
  const candidate = await loadTree(get, original.tree, [path]);
  const file = candidate.get(path);
  ok(file && file.mode === "100644" && file.sha === old.get(path)?.sha);
  let previous: Awaited<ReturnType<typeof sharedBlob>> | undefined;
  let parent = original.base;
  for (const sha of steps) {
    const target = object(await get("/git/commits/" + sha));
    const after = object(target.tree).sha;
    ok(
      target.sha === sha &&
        Array.isArray(target.parents) &&
        target.parents.length === 1 &&
        object(target.parents[0]).sha === parent &&
        typeof after === "string" &&
        /^[a-f0-9]{40}$/.test(after),
    );
    const disjoint = pnpm?.disjointCommits?.includes(sha);
    const source = disjoint || pnpm?.sourceCommits?.includes(sha);
    let paths = changes.get(sha) ?? [path];
    const updated = await loadTree(get, after, paths);
    const direction = directions.get(sha);
    const shared = pnpm?.sharedLine?.commit === sha || direction ? pnpm?.sharedLine : undefined;
    if (source) {
      paths = [...updated.keys()].filter((name) => updated.get(name)?.sha !== old.get(name)?.sha);
      if (disjoint) for (const name of old.keys()) if (!updated.has(name)) paths.push(name);
      ok(paths.length > 0 && paths.length <= 128);
      const reviewed = tooling.get(sha);
      if (reviewed) ok(reviewed.size === paths.length && paths.every((name) => reviewed.has(name)));
      if (shared) ok(paths.includes(shared.path));
      for (const name of paths) {
        if (disjoint) {
          if (reviewed && !updated.has(name) && /^maestro\/subflows\/[\w-]+\.yaml$/.test(name))
            continue;
          if (reviewed && updated.has(name)) {
            if (
              old.has(name) &&
              (name === preflight ||
                /^packages\/expo-e2e\/tests\/(?:helpers|fixtures)\/e2e-seed(?:\.test)?\.cjs$/.test(
                  name,
                ))
            )
              continue;
            if (
              old.has(name) &&
              ((name === "pnpm-lock.yaml" &&
                reviewed.has("package.json") &&
                old.has("package.json") &&
                updated.has("package.json")) ||
                [
                  "package.json",
                  "index.ts",
                  "app.config.ts",
                  "specs/api-app/openapi.yaml",
                  "test-contracts/questionnaire-catalog-literals.json",
                ].includes(name) ||
                /^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(name))
            )
              continue;
            if (
              /^(?:(?:AGENTS|TESTING)\.md|docs\/(?:[\w-]+\/)*[\w-]+\.md|scripts\/(?:__tests__\/)?[\w.-]+\.[cm]js|maestro\/subflows\/[\w-]+\.yaml)$/.test(
                name,
              )
            )
              continue;
          }
          if (/^assets\/(?:[\w -]+\/)*[\w .-]+\.(?:png|jpg)$/.test(name)) continue;
          if (!updated.has(name)) {
            ok(/^src\/(?:[\w-]+\/)*[\w.-]+\.[jt]sx?$/.test(name));
            continue;
          }
          if (
            old.has(name) &&
            [
              "docs/open-source-attributions.md",
              "test-contracts/e2e-selectors.json",
              "src/features/attributions/generatedAttributions.json",
              "src/features/attributions/generatedAttributions.sha256",
            ].includes(name)
          )
            continue;
        }
        if (
          (shared || disjoint) &&
          old.has(name) &&
          /^maestro\/(?:README\.md|[\w-]+\.yaml)$/.test(name)
        )
          continue;
        if (old.has(name) && /^packages\/expo-e2e\/tests\/[\w-]+\.spec\.cjs$/.test(name)) continue;
        ok(
          /^(?:src\/(?:[\w-]+\/)*[\w.-]+\.[jt]sx?|src\/i18n\/[\w-]+\.json|fastlane\/metadata\/[\w-]+\/[\w-]+\.txt)$/.test(
            name,
          ),
        );
      }
    }
    for (const name of paths) {
      const a = old.get(name),
        b = updated.get(name),
        staged = candidate.get(name);
      if (disjoint && !b) {
        ok(a && a.mode === "100644" && staged?.mode === a.mode && staged.sha === a.sha);
        old.delete(name);
        candidate.delete(name);
        continue;
      }
      if (source && !a && name !== shared?.path) {
        ok(!staged && b?.mode === "100644");
        old.set(name, b);
        candidate.set(name, b);
        continue;
      }
      ok(
        a &&
          b &&
          staged &&
          (a.mode === "100644" ||
            (disjoint &&
              tooling.get(sha)?.has(name) &&
              name === preflight &&
              a.mode === "100755")) &&
          b.mode === a.mode &&
          a.sha !== b.sha &&
          staged.mode === a.mode,
      );
      old.set(name, b);
      if (shared && name === shared.path) {
        if (direction) ok(previous);
        previous = await sharedBlob(
          get,
          previous?.line ?? shared.line,
          a.sha,
          staged.sha,
          b.sha,
          direction,
          previous?.merged,
        );
        candidate.set(name, { ...b, sha: previous.sha });
      } else {
        ok(staged.sha === a.sha);
        candidate.set(name, b);
      }
    }
    ok(treeHash(old.values()) === after);
    parent = sha;
  }
  return { base: parent, tree: treeHash(candidate.values()) };
}
