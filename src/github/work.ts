import { string } from "../connectors/http.ts";
import type { Engine } from "../review.ts";
import { object, requireValue as ok, positiveId } from "./rest.ts";
export function sha(value: unknown) {
  ok(typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value));
  return value;
}

type Read = (path: string) => Promise<unknown>;
export async function scanWork({
  get,
  read,
  repoId,
  target,
  own,
  match,
  expected,
  published,
  paths,
  linkedBranch,
  previous,
  issueNumber,
  resume,
  checkDrafts,
}: {
  get: Read;
  read: Read;
  repoId: number;
  target: { branch: string; head: string };
  own: string;
  match: RegExp;
  expected?: string;
  published?: string;
  paths: string[];
  linkedBranch?: string;
  previous: number[];
  issueNumber?: number;
  checkDrafts?: boolean;
  resume?: (commit: string) => Promise<boolean>;
}) {
  const active: string[] = [];
  let weak = false,
    merged = false,
    edited = false;
  const branches = await get("/branches?per_page=100");
  const pulls = await get("/pulls?state=open&per_page=100");
  ok(
    Array.isArray(branches) &&
      Array.isArray(pulls) &&
      branches.length <= 1000 &&
      pulls.length <= 1000,
  );
  const tracked = new Set(previous);
  if (!expected && resume) {
    const branch = branches.map(object).find((b) => b.name === own);
    if (branch) {
      const commit = sha(object(branch.commit).sha);
      if (await resume(commit)) expected = commit;
    }
  }
  async function overlaps(head: string) {
    const diff = object(await read(`/compare/${target.head}...${head}`));
    ok(Array.isArray(diff.files) && diff.files.length < 300);
    return diff.files.some((raw) => {
      const f = object(raw);
      return (
        paths.includes(string(f.filename)) ||
        (typeof f.previous_filename === "string" && paths.includes(f.previous_filename))
      );
    });
  }
  let draftOverlap = false;
  let comparisons = 0;
  const open = new Set<number>();
  const refs = new Set<string>();
  for (const raw of pulls) {
    const p = object(raw),
      h = object(p.head),
      ref = string(h.ref);
    ok(positiveId(p.number) && p.state === "open");
    const origin = h.repo === null ? null : object(h.repo).id;
    ok(origin === null || positiveId(origin));
    const local = origin === repoId;
    if (local && ref === own) {
      if (sha(h.sha) !== expected || (published && !published.endsWith(`/${p.number}`)))
        edited = true;
      continue;
    }
    if (
      local &&
      issueNumber &&
      ref.startsWith("hexybot/draft-") &&
      (p.title === `HexyBot draft for #${issueNumber} (${ref.slice(14)})` ||
        (/^[a-f0-9]{1,64}$/.test(ref.slice(14)) &&
          typeof p.body === "string" &&
          p.body.endsWith(
            `\n\n\`HexyBot draft for #${issueNumber} (${ref.slice(14)})\`\n\n</details>`,
          )))
    )
      tracked.add(p.number);
    if (tracked.has(p.number) || (local && (ref === linkedBranch || match.test(ref)))) {
      tracked.add(p.number);
      open.add(p.number);
      if (local) refs.add(ref);
      active.push(`pr:${p.number}:${sha(h.sha)}:${string(object(p.base).ref)}`);
    } else {
      if (match.test(ref) || (typeof p.title === "string" && match.test(p.title))) weak = true;
      if (
        checkDrafts &&
        !draftOverlap &&
        local &&
        /^hexybot\/draft-[a-f0-9]{32}$/.test(ref) &&
        string(object(p.base).ref) === target.branch
      ) {
        ok(++comparisons <= 20);
        draftOverlap = await overlaps(sha(h.sha));
      }
    }
  }
  ok(tracked.size <= 20);
  for (const n of tracked) {
    if (open.has(n)) continue;
    const p = object(await read(`/pulls/${n}`));
    ok(p.number === n && p.state === "closed" && typeof p.merged === "boolean");
    if (p.merged && object(p.base).ref === target.branch) merged = true;
  }

  let foundOwn = false;
  for (const raw of branches) {
    const b = object(raw),
      name = string(b.name),
      head = sha(object(b.commit).sha);
    if (name === own) {
      foundOwn = true;
      if (head !== expected) edited = true;
      continue;
    }
    if (name === target.branch || refs.has(name) || head === target.head) continue;
    if (name === linkedBranch) active.push(`branch:${head}`);
    else if (match.test(name)) {
      weak = true;
      if (await overlaps(head)) active.push(`overlap:${head}`);
    }
  }

  return {
    draftOverlap,
    active,
    weak,
    merged,
    edited,
    foundOwn,
    pulls: [...tracked].sort((a, b) => a - b),
  };
}
// A slow provider must not keep working on a revoked ticket. Join any
// outstanding check before returning so it cannot race publication or db.close().
export function interruptible(engine: Engine, authorize: () => Promise<void>): Engine {
  return async (system, data, signal, fallback) => {
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    let pending: Promise<void> | undefined;
    const timer = setInterval(() => {
      if (pending || combined.aborted) return;
      pending = authorize()
        .catch((error) => controller.abort(error))
        .finally(() => {
          pending = undefined;
        });
    }, 30000);
    let result: string;
    try {
      result = await engine(system, data, combined, fallback);
    } catch (error) {
      controller.signal.throwIfAborted();
      throw error;
    } finally {
      clearInterval(timer);
      await pending;
    }
    combined.throwIfAborted();
    return result;
  };
}
