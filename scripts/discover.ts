import { execFileSync } from "node:child_process";
import { preflight } from "../src/drafts/preflight.ts";
import { inspectWorkflow } from "../src/sources/discovery.ts";

const git = (...args: string[]) =>
  execFileSync("git", ["--no-lazy-fetch", "--no-replace-objects", ...args], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
const head = git("rev-parse", "--verify", "HEAD^{commit}").trim();
const files = git("ls-tree", "--full-tree", "-rlz", head).split("\0").filter(Boolean);
const workflows = [];
const platforms = new Set<string>();
for (const file of files) {
  const tab = file.indexOf("\t");
  const [mode, , hash, size] = file.slice(0, tab).split(/ +/);
  const path = file.slice(tab + 1);
  if (!mode?.startsWith("100") || !hash) continue;
  const platform = /^(ios|android|maestro|playwright|\.maestro)\//.exec(path)?.[1];
  if (platform) platforms.add(platform);
  if (!/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) continue;
  if (workflows.length >= 200) throw new Error("Workflow inventory limit exceeded");
  const info = Number(size) <= 256 * 1024 ? inspectWorkflow(git("cat-file", "blob", hash)) : null;
  workflows.push({ path, info });
}
const selection = process.argv.slice(2);
const full = await preflight();
const sparse = selection.length ? await preflight(selection) : undefined;
if (head !== git("rev-parse", "--verify", "HEAD^{commit}").trim())
  throw new Error("HEAD changed during inspection");
console.log(JSON.stringify({ head, full, sparse, platforms: [...platforms], workflows }, null, 2));
