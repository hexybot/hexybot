import { appSlug } from "../app-identity.ts";
import { controlPath, digest } from "../core.ts";
import { safePath, secretPath } from "../drafts/tree.ts";
import { codeOwners } from "./codeowners.ts";
import { object, requireValue as ok, positiveId, Rest, sameName } from "./rest.ts";

export type Scope = { repo: string; repoId: number; ownerId: number; bot?: number };
const capabilities = ["review", "takeover", "repair", "merge", "deploy", "own"];
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
function reader(repo: string, token: string, request: typeof fetch) {
  const api = new Rest(token, request);
  return async (path: string) => {
    const page = await api.json(`/repos/${repo}${path}`);
    ok(!page.next);
    return page.data;
  };
}
async function trustedTip(
  get: ReturnType<typeof reader>,
  name: string,
  ownerId: number,
  repoId?: number,
) {
  const r = object(await get(""));
  const branch = r.default_branch;
  ok(
    sameName(r.full_name, name) &&
      object(r.owner).id === ownerId &&
      (!repoId || r.id === repoId) &&
      typeof branch === "string" &&
      /^[\w/-]+$/.test(branch) &&
      !branch.includes(".."),
  );
  const ref = object(await get(`/git/ref/heads/${branch}`));
  const target = object(ref.object);
  ok(ref.ref === `refs/heads/${branch}` && target.type === "commit");
  const tip = target.sha;
  ok(typeof tip === "string" && sha.test(tip));
  return { branch, tip };
}
export async function authority(
  scope: Scope,
  token: string,
  disabled: unknown,
  request: typeof fetch = fetch,
) {
  const { repo, repoId, ownerId, bot } = scope;
  ok(
    /^[\w-]+\/[\w.-]+$/.test(repo) &&
      !repo.includes("..") &&
      positiveId(ownerId) &&
      positiveId(repoId),
  );
  ok(
    Array.isArray(disabled) &&
      disabled.every((v) => typeof v === "string" && capabilities.includes(v)),
  );
  let grant: Record<string, unknown> = {};
  let revision = "";
  if (token) {
    const root = `${repo.split("/")[0]}/.github`;
    const get = reader(root, token, request);
    revision = (await trustedTip(get, root, ownerId)).tip;
    const file = object(await get(`/contents/hexybot.json?ref=${revision}`));
    ok(
      file.type === "file" &&
        file.encoding === "base64" &&
        typeof file.content === "string" &&
        file.content.length <= 100000,
    );
    const policy = object(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(file.content, "base64")),
      ),
    );
    ok(policy.ownerId === ownerId);
    grant = object(object(policy.repositories)[String(repoId)]);
    ok(Object.entries(grant).every(([k, v]) => capabilities.includes(k) && typeof v === "boolean"));
  }
  const allow = (key: string) => grant[key] === true && !disabled.includes(key);
  const takeover = allow("takeover");
  const merge = takeover && allow("merge");
  return {
    revision,
    bot,
    own: grant.own !== false && !disabled.includes("own"),
    review: allow("review"),
    takeover,
    repair: takeover && allow("repair"),
    merge,
    deploy: merge && allow("deploy"),
  };
}
export function canReview(
  pr: Record<string, unknown>,
  permissions: Awaited<ReturnType<typeof authority>>,
) {
  if (permissions.review) return true;
  const user = object(pr.user),
    ref = object(pr.head).ref;
  return (
    permissions.own &&
    positiveId(permissions.bot) &&
    user.id === permissions.bot &&
    user.type === "Bot" &&
    typeof ref === "string" &&
    /^hexybot\/draft-[a-f0-9]{32}$/.test(ref)
  );
}
export async function authorizeTakeover(
  scope: Scope,
  pr: number,
  comment: number,
  readToken: string,
  orgToken: string,
  disabled: unknown,
  request: typeof fetch = fetch,
  memberToken = "",
) {
  const access = await authority(scope, orgToken, disabled, request);
  ok(access.takeover && positiveId(pr) && positiveId(comment) && readToken);
  const { repo, ownerId, repoId } = scope;
  const get = reader(repo, readToken, request);
  const { branch, tip } = await trustedTip(get, repo, ownerId, repoId);
  const item = object(await get(`/issues/comments/${comment}`));
  const actor = object(item.user),
    login = actor.login;
  ok(
    item.id === comment &&
      item.issue_url === `https://api.github.com/repos/${repo}/issues/${pr}` &&
      typeof item.created_at === "string" &&
      item.created_at === item.updated_at &&
      actor.type === "User" &&
      positiveId(actor.id) &&
      typeof login === "string" &&
      /^[\w-]+$/.test(login),
  );
  const permission = object(await get(`/collaborators/${login}/permission`));
  const user = object(permission.user);
  ok(
    user.id === actor.id &&
      user.type === "User" &&
      sameName(user.login, login) &&
      (permission.permission === "write" || permission.permission === "admin"),
  );
  const pull = object(await get(`/pulls/${pr}`));
  const source = object(pull.head),
    base = object(pull.base),
    head = source.sha;
  ok(
    pull.number === pr &&
      pull.state === "open" &&
      object(source.repo).id === repoId &&
      object(base.repo).id === repoId &&
      typeof source.ref === "string" &&
      source.ref !== branch &&
      base.ref === branch &&
      base.sha === tip &&
      typeof head === "string" &&
      sha.test(head) &&
      head !== tip &&
      item.body === `@${appSlug} takeover ${head} ${tip}`,
  );
  const files = await get(`/pulls/${pr}/files?per_page=100`);
  ok(
    Array.isArray(files) &&
      files.length &&
      files.length <= 100 &&
      files.length === pull.changed_files,
  );
  const paths: string[] = [];
  for (const raw of files) {
    const file = object(raw);
    ok(file.status !== "renamed" || typeof file.previous_filename === "string");
    for (const path of [
      file.filename,
      ...(file.previous_filename === undefined ? [] : [file.previous_filename]),
    ]) {
      safePath(path);
      ok(!controlPath(path) && !secretPath(path) && !/^\.github\//i.test(path));
      paths.push(path);
    }
  }
  const assigned = codeOwners(await get(`/contents/.github/CODEOWNERS?ref=${tip}`), paths);
  const remaining = assigned.filter((owners) => !owners.some((h) => sameName(h, `@${login}`)));
  if (remaining.length) {
    ok(memberToken);
    const teams = await get("/teams?per_page=100");
    ok(Array.isArray(teams));
    const org = repo.split("/")[0];
    const memberships = new Map<string, boolean>();
    const api = new Rest(memberToken, request);
    for (const owners of remaining) {
      for (const handle of owners) {
        const [owner, slug] = handle.slice(1).split("/");
        if (!slug || !sameName(owner, String(org)) || memberships.has(handle)) continue;
        const team = teams.find((t) => sameName(t.slug, slug));
        if (team?.privacy !== "closed" || !["push", "maintain", "admin"].includes(team.permission))
          continue;
        ok(memberships.size < 8);
        const page = await api.json(`/orgs/${org}/teams/${slug}/memberships/${login}`);
        ok(!page.next);
        memberships.set(handle, object(page.data).state === "active");
      }
      ok(owners.some((h) => memberships.get(h)));
    }
  }
  const fresh = object(await get(`/pulls/${pr}`));
  ok(
    fresh.number === pr &&
      fresh.state === "open" &&
      object(fresh.head).sha === head &&
      object(fresh.head).ref === source.ref &&
      object(fresh.base).ref === branch &&
      object(fresh.base).sha === tip,
  );
  return {
    access,
    head,
    base: tip,
    branch,
    ref: source.ref,
    actor: actor.id,
    paths,
    key: digest([access, scope, pr, comment, actor.id, source.ref, head, branch, tip, paths]),
  };
}
