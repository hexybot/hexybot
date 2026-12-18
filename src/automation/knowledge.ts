import { concepts } from "../concepts.ts";
import { digest, instructionOverride, riskyText, unsafeChar } from "../core.ts";
import { repositoryContext } from "../drafts/context.ts";
import { checkCredentials } from "../drafts/workflow.ts";
import { object, requireValue as ok, positiveId, Rest, sameName } from "../github/rest.ts";
import type { Queue } from "./queue.ts";
export function knowledgeConfig(value: unknown) {
  const { history = false, references = [], drafts = false } = object(value);
  ok(
    Object.keys(object(value)).every((k) => ["history", "references", "drafts"].includes(k)) &&
      typeof drafts === "boolean" &&
      typeof history === "boolean" &&
      Array.isArray(references) &&
      references.length <= 2,
  );
  return {
    history,
    ...(drafts ? { drafts: true } : {}),
    references: references.map((raw) => {
      const { repo, repoId, sha, paths, ownerId } = object(raw);
      ok(
        Object.keys(raw).length === (ownerId === undefined ? 4 : 5) &&
          (ownerId === undefined || positiveId(ownerId)) &&
          typeof repo === "string" &&
          /^[a-z0-9-]+\/[a-z0-9_-][a-z0-9._-]*$/i.test(repo) &&
          positiveId(repoId) &&
          typeof sha === "string" &&
          /^[a-f0-9]{40}$/.test(sha) &&
          Array.isArray(paths) &&
          paths.length &&
          paths.length <= 4 &&
          paths.every(
            (p) =>
              typeof p === "string" &&
              p.length <= 240 &&
              /^[\w-][\w./-]*$/.test(p) &&
              !p
                .replace(/\/$/, "")
                .split("/")
                .some((x) => !x || x.startsWith(".")),
          ),
      );
      return { repo, repoId, sha, ...(ownerId ? { ownerId } : {}), paths: paths as string[] };
    }),
  };
}
export function indexFor(q: Queue) {
  return (sha: string, content: string) => {
    const key = digest(["v1", q.p.revision, sha]);
    const saved = q.db
      .prepare("SELECT terms FROM concepts WHERE tenant=? AND id=?")
      .get(q.p.tenant, key);
    if (saved) return JSON.parse(String(saved.terms)) as string[];
    const terms = concepts(content).slice(0, 512).map(digest);
    q.db
      .prepare("INSERT OR IGNORE INTO concepts VALUES(?,?,?)")
      .run(q.p.tenant, key, JSON.stringify(terms));
    q.db
      .prepare(
        "DELETE FROM concepts WHERE tenant=? AND rowid NOT IN (SELECT rowid FROM concepts WHERE tenant=? ORDER BY rowid DESC LIMIT 256)",
      )
      .run(q.p.tenant, q.p.tenant);
    return terms;
  };
}
export async function knowledge(
  q: Queue,
  token: string,
  request: typeof fetch,
  head: string,
  paths: string[],
  query: string,
  env: NodeJS.ProcessEnv,
) {
  const config = q.p.knowledge;
  if (!config) return;
  const commits = [];
  if (config.history) {
    const api = new Rest(token, request);
    const terms = new Set(concepts(query));
    for (const path of paths.slice(0, 3)) {
      const { data } = await api.json(
        `/repos/${q.p.repo}/commits?sha=${head}&path=${encodeURIComponent(path)}&per_page=10`,
      );
      ok(Array.isArray(data) && data.length <= 10);
      for (const row of data) {
        const message = object(row.commit).message;
        ok(
          typeof message === "string" &&
            typeof row.sha === "string" &&
            /^[a-f0-9]{40}$/.test(row.sha),
        );
        const title = message.split("\n", 1)[0]?.trim();
        if (
          !title ||
          title.length > 160 ||
          unsafeChar.test(title) ||
          instructionOverride(title) ||
          riskyText.test(title) ||
          !concepts(title).some((t) => terms.has(t))
        )
          continue;
        commits.push({ path, sha: row.sha, title });
      }
    }
  }
  const references = [];
  for (const ref of config.references) {
    const key = ref.ownerId
      ? env[`HEXYBOT_PRIVATE_READ_${q.p.installation}_${q.p.repoId}_${ref.repoId}`]
      : env[`HEXYBOT_READ_${ref.repoId}`];
    ok(key);
    const api = new Rest(key, request);
    const read = async (path: string) => object((await api.json(`/repos/${ref.repo}${path}`)).data);
    const repo = await read("");
    ok(repo.id === ref.repoId && sameName(repo.full_name, ref.repo));
    if (ref.ownerId) {
      ok(
        repo.private === true &&
          repo.visibility === "private" &&
          object(repo.owner).id === ref.ownerId,
      );
      const target = object((await new Rest(token, request).json(`/repos/${q.p.repo}`)).data);
      ok(
        target.id === q.p.repoId &&
          sameName(target.full_name, q.p.repo) &&
          target.private === true &&
          target.visibility === "private" &&
          object(target.owner).id === ref.ownerId,
      );
    } else ok(repo.private === false && repo.visibility === "public");
    const files = await repositoryContext(read, ref.sha, ref.paths, query, indexFor(q));
    checkCredentials(JSON.stringify(files), key);
    references.push({ repo: ref.repo, sha: ref.sha, files: files.slice(0, 2) });
  }
  return { commits: commits.slice(0, 8), references };
}
