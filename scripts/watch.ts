import { object, requireValue as ok } from "../src/github/rest.ts";
import { watch } from "../src/github/watch.ts";

const { GH_TOKEN, GITHUB_REPOSITORY, GITHUB_REPOSITORY_ID, HEXYBOT_DRAFT_POLICY } = process.env;
ok(GH_TOKEN && GITHUB_REPOSITORY && GITHUB_REPOSITORY_ID && HEXYBOT_DRAFT_POLICY);
const p = object(JSON.parse(HEXYBOT_DRAFT_POLICY));
ok(
  p.enabled === true &&
    p.githubIssues !== false &&
    p.repo === GITHUB_REPOSITORY &&
    p.repoId === Number(GITHUB_REPOSITORY_ID) &&
    Array.isArray(p.paths) &&
    p.paths.every((path) => typeof path === "string"),
);
await watch(
  { repo: GITHUB_REPOSITORY, repoId: Number(GITHUB_REPOSITORY_ID) },
  p.paths,
  GH_TOKEN,
  fetch,
  Date.now(),
  process.env.HEXYBOT_WATCH_ISSUE ? Number(process.env.HEXYBOT_WATCH_ISSUE) : undefined,
);
