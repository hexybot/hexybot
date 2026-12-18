import { randomUUID } from "node:crypto";
import { object, requireValue as ok, positiveId, Rest } from "./github/rest.ts";

// Run only in an explicitly selected, disposable private repository.
export async function pilot(
  config: unknown,
  token: string,
  request: typeof fetch,
  record: (receipt: unknown) => void,
  verify?: (number: number) => Promise<void>,
) {
  const { repo, repoId, actor, kind, branch, head } = object(config);
  ok(
    token &&
      typeof repo === "string" &&
      /^[\w-]+\/[\w.-]+$/.test(repo) &&
      !repo.endsWith("/..") &&
      !repo.endsWith("/.") &&
      positiveId(repoId) &&
      positiveId(actor) &&
      (kind === "issue" || kind === "pr"),
  );
  const api = new Rest(token, request);
  const root = `/repos/${repo}`;
  const get = async (path: string) => {
    const page = await api.json(root + path);
    ok(!page.next);
    return page.data;
  };
  const identity = async () => {
    const repository = object(await get(""));
    ok(
      repository.id === repoId &&
        repository.full_name === repo &&
        repository.private === true &&
        object((await api.json("/user")).data).id === actor,
    );
    return repository.default_branch;
  };
  const base = await identity();
  const pr = kind === "pr";
  if (pr) {
    ok(
      typeof base === "string" &&
        typeof branch === "string" &&
        /^test\/hexybot-[a-z0-9-]{4,60}$/.test(branch) &&
        branch !== base &&
        typeof head === "string" &&
        /^[a-f0-9]{40}$/.test(head),
    );
    ok(object(object(await get(`/git/ref/heads/${branch}`)).object).sha === head);
  }
  const empty = async () => {
    const open = await get("/issues?state=open&per_page=100");
    return Array.isArray(open) && open.length === 0;
  };
  ok(await empty());
  const run = randomUUID();
  const title = `[Synthetic HexyBot E2E] ${run}`;
  const body = `Disposable API verification only. Run ${run}. Do not merge.`;
  const route = pr ? "/pulls" : "/issues";
  const write = async (path: string, method: "POST" | "PATCH", data: unknown) => {
    const response = await request(`https://api.github.com${root}${path}`, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    ok(response.status === (method === "POST" ? 201 : 200));
    return object(await response.json());
  };
  const start = { repoId, actor, run, kind, ...(pr ? { head } : {}) };
  record({ ...start, stage: "starting" });
  const created = await write(route, "POST", {
    title,
    body,
    ...(pr ? { draft: true, base, head: branch } : {}),
  });
  const { id, number } = created;
  ok(positiveId(id) && positiveId(number));
  const path = `${route}/${number}`;
  const receipt = {
    ...start,
    id,
    number,
    url: `https://github.com/${repo}${pr ? "/pull/" : "/issues/"}${number}`,
  };
  const inspect = async () => {
    const item = object(await get(path));
    ok(
      item.number === number &&
        item.id === id &&
        object(item.user).id === actor &&
        item.title === title &&
        item.body === body,
    );
    if (pr) {
      const source = object(item.head);
      ok(
        source.sha === head &&
          source.ref === branch &&
          object(source.repo).id === repoId &&
          item.merged === false &&
          item.draft === true,
      );
    } else ok(!item.pull_request);
    return item;
  };
  let verified = false;
  let clean = false;
  try {
    record({ ...receipt, stage: "created" });
    ok((await inspect()).state === "open");
    await verify?.(number);
    verified = true;
  } catch {
    verified = false;
  } finally {
    try {
      ok((await identity()) === base);
      if (pr) {
        const reviews = await get(`${path}/reviews?per_page=100`);
        ok(Array.isArray(reviews) && reviews.length === 0);
      }
      const item = await inspect();
      ok(
        item.comments === 0 &&
          Array.isArray(item.assignees) &&
          !item.assignees.length &&
          (!pr || item.review_comments === 0),
      );
      if (item.state === "open") {
        // Never retry an ambiguous write. Re-read the exact artifact first.
        await write(path, "PATCH", { state: "closed" }).catch(() => undefined);
      }
      clean = (await inspect()).state === "closed" && (await empty());
    } catch {
      clean = false;
    }
  }
  const result = { ...receipt, verified, clean };
  record(result);
  return result;
}
