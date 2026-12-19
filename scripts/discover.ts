import { execFileSync } from "node:child_process";
import { secret } from "../src/connectors/http.ts";
import { preflight } from "../src/drafts/preflight.ts";
import { inspectWorkflow, repositorySignals, workflowIds } from "../src/sources/discovery.ts";
import { github } from "../src/sources/github.ts";

const git = (...args: string[]) =>
  execFileSync("git", ["--no-lazy-fetch", "--no-replace-objects", ...args], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
const head = git("rev-parse", "--verify", "HEAD^{commit}").trim();
const files = git("ls-tree", "--full-tree", "-rlz", head).split("\0").filter(Boolean);
const selection = process.argv.slice(2);
let remote: { repo: string; repoId: number; head: string; branch: string } | undefined;
let lookup: Awaited<ReturnType<typeof workflowIds>> | undefined;
if (selection[0] === "--github") {
  const [, repo, number] = selection.splice(0, 3);
  if (!repo || !number) throw new Error("Expected owner/repository and repository ID");
  const repoId = Number(number);
  const api = github({ repo, repoId }, secret(process.env, "HEXYBOT_SOURCE_READ"), fetch);
  const { head, branch } = await api.identity();
  remote = { repo, repoId, head, branch };
  lookup = await workflowIds(api.get, head);
}
const workflows = [];
const regularPaths: string[] = [];
const platforms = new Set<string>();
for (const file of files) {
  const tab = file.indexOf("\t");
  const [mode, , hash, size] = file.slice(0, tab).split(/ +/);
  const path = file.slice(tab + 1);
  if ((mode !== "100644" && mode !== "100755") || !hash) continue;
  regularPaths.push(path);
  const platform = /^(ios|android|maestro|playwright|\.maestro)\//.exec(path)?.[1];
  if (platform) platforms.add(platform);
  if (!/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) continue;
  if (workflows.length >= 200) throw new Error("Workflow inventory limit exceeded");
  const info = Number(size) <= 256 * 1024 ? inspectWorkflow(git("cat-file", "blob", hash)) : null;
  workflows.push({ path, info, workflow: lookup?.(path, hash) });
}

const full = await preflight();
const sparse = selection.length ? await preflight(selection) : undefined;
if (head !== git("rev-parse", "--verify", "HEAD^{commit}").trim())
  throw new Error("HEAD changed during inspection");
console.log(
  JSON.stringify(
    {
      head,
      remote,
      full,
      sparse,
      platforms: [...platforms],
      workflows,
      context: repositorySignals(regularPaths),
    },
    null,
    2,
  ),
);
