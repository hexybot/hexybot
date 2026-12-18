import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { object, positiveId, Rest } from "../src/github/rest.ts";

const locks = ["bun.lock", "package-lock.json", "pnpm-lock.yaml"];

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const sections = ["dependencies", "devDependencies"];

export function safeUpdate(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  files: string[],
  expectedLocks: string[] = locks,
) {
  const filesRequired = ["package.json", ...expectedLocks];
  if (!expectedLocks.length || expectedLocks.some((file) => !locks.includes(file))) return false;
  if (files.length !== filesRequired.length || !filesRequired.every((file) => files.includes(file)))
    return false;
  const metadata = (manifest: Record<string, unknown>) =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries(manifest)
          .filter(([name]) => !sections.includes(name))
          .sort(([a], [b]) => a.localeCompare(b)),
      ),
    );
  if (metadata(before) !== metadata(after)) return false;
  let patches = 0;
  for (const section of sections) {
    const old = object(before[section] ?? {}),
      next = object(after[section] ?? {});
    if (Object.keys(old).length !== Object.keys(next).length) return false;
    for (const [name, version] of Object.entries(old)) {
      if (!Object.hasOwn(next, name)) return false;
      const updated = next[name];
      if (updated === version) continue;
      const previous = typeof version === "string" ? stable.exec(version) : null;
      const current = typeof updated === "string" ? stable.exec(updated) : null;
      if (
        !previous ||
        !current ||
        previous[1] !== current[1] ||
        previous[2] !== current[2] ||
        BigInt(current[3] ?? "-1") <= BigInt(previous[3] ?? "-1")
      )
        return false;
      patches++;
    }
  }
  return patches === 1;
}

async function main() {
  const token = process.env.GH_TOKEN,
    repo = process.env.GITHUB_REPOSITORY,
    file = process.env.GITHUB_EVENT_PATH;
  if (
    !token ||
    !repo ||
    !file ||
    !/^[-\w]+\/[-\w.]+$/.test(repo) ||
    process.env.GITHUB_EVENT_NAME !== "workflow_run"
  )
    throw new Error("Expected a trusted workflow completion.");
  const event = object(JSON.parse(readFileSync(file, "utf8")));
  const run = object(event.workflow_run),
    repository = object(event.repository);
  const head = run.head_sha;
  if (
    event.action !== "completed" ||
    run.event !== "pull_request" ||
    run.conclusion !== "success" ||
    run.path !== ".github/workflows/checks.yml" ||
    typeof head !== "string" ||
    !/^[a-f0-9]{40}$/.test(head) ||
    !positiveId(repository.id) ||
    !positiveId(run.id) ||
    repository.full_name !== repo
  )
    return;
  const api = new Rest(token, fetch),
    root = `/repos/${repo}`;
  const list = async (path: string) => {
    const page = await api.json(root + path);
    if (page.next || !Array.isArray(page.data)) throw new Error("Incomplete GitHub result.");
    return page.data.map(object);
  };
  const matches = (await list(`/commits/${head}/pulls?per_page=20`)).filter(
    (pr) =>
      pr.state === "open" &&
      object(pr.head).sha === head &&
      object(pr.base).ref === repository.default_branch,
  );
  if (matches.length !== 1) return;
  const number = matches[0]?.number;
  if (!positiveId(number)) return;
  const eligible = async () => {
    const pr = object((await api.json(`${root}/pulls/${number}`)).data);
    const user = object(pr.user),
      source = object(pr.head),
      base = object(pr.base);
    if (
      pr.state !== "open" ||
      pr.draft !== false ||
      pr.mergeable_state !== "clean" ||
      user.login !== "dependabot[bot]" ||
      user.type !== "Bot" ||
      user.id !== 49699333 ||
      source.sha !== head ||
      object(source.repo).id !== repository.id ||
      object(base.repo).id !== repository.id ||
      base.ref !== repository.default_branch
    )
      return;
    const current = object(
      (await api.json(`${root}/commits/${encodeURIComponent(String(base.ref))}`)).data,
    ).sha;
    if (typeof current !== "string" || !/^[a-f0-9]{40}$/.test(current)) return;
    const compare = object(
      (await api.json(`${root}/compare/${current}...${head}?per_page=1`)).data,
    );
    if (
      compare.status !== "ahead" ||
      compare.behind_by !== 0 ||
      object(compare.merge_base_commit).sha !== current
    )
      return;
    return current;
  };
  const base = await eligible();
  if (!base) return;
  const changed = await list(`/pulls/${number}/files?per_page=10`);
  if (changed.some((f) => f.status !== "modified" || typeof f.filename !== "string")) return;
  const manifest = async (sha: string) => {
    const data = object((await api.json(`${root}/contents/package.json?ref=${sha}`)).data);
    if (typeof data.content !== "string" || data.encoding !== "base64")
      throw new Error("Package manifest unavailable.");
    return object(JSON.parse(Buffer.from(data.content, "base64").toString("utf8")));
  };
  const expectedLocks = execFileSync("git", ["ls-files", "--", ...locks], { encoding: "utf8" })
    .trim()
    .split("\n")
    .filter(Boolean);
  if (
    !safeUpdate(
      await manifest(base),
      await manifest(head),
      changed.map((f) => String(f.filename)),
      expectedLocks,
    )
  ) {
    console.log("Dependabot change needs review under the repository policy.");
    return;
  }
  if ((await eligible()) !== base) throw new Error("PR or base changed before merge.");
  if (process.env.HEXYBOT_DEPENDABOT_AUTOMERGE !== "true") {
    console.log(`Dependabot PR #${number} is eligible for a squash merge at ${head.slice(0, 12)}.`);
    return;
  }
  const response = await fetch(`https://api.github.com${root}/pulls/${number}/merge`, {
    method: "PUT",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ sha: head, merge_method: "squash" }),
  });
  if (!response.ok || object(await response.json()).merged !== true)
    throw new Error(`GitHub declined the merge (HTTP ${response.status}).`);
  console.log(`Merged eligible Dependabot PR #${number}.`);
}

if (import.meta.main) await main();
