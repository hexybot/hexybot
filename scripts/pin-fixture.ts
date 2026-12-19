// Synthetic responses for the clean-checkout smoke tests. Never forward requests.
const sha = "a".repeat(40);
const user = { id: 9, type: "User", login: "maintainer" };
globalThis.fetch = async (input, init) => {
  const path = new URL(String(input)).pathname;
  if (path === "/graphql" && !String(init?.body).includes("mutation"))
    return Response.json({
      data: {
        repository: {
          databaseId: 7,
          issue: {
            number: 5,
            closedByPullRequestsReferences: { pageInfo: { hasNextPage: false }, nodes: [] },
          },
        },
      },
    });
  if (init?.method && init.method !== "GET") throw Error("Unexpected write");
  const data: Record<string, unknown> = {
    "/repos/example/repo": {
      id: 7,
      visibility: "private",
      private: true,
      full_name: "example/repo",
      default_branch: "main",
    },
    "/repos/example/repo/pulls/5": {
      number: 5,
      head: { sha },
      base: { sha: "b".repeat(40) },
      user: { id: 1 },
      state: "open",
      draft: false,
      mergeable: true,
    },
    "/repos/example/repo/pulls/5/reviews": ["CHANGES_REQUESTED", "PENDING"].map((state) => ({
      state,
      commit_id: sha,
      user,
    })),
    "/repos/example/repo/pulls/5/comments": [],
    [`/repos/example/repo/commits/${sha}/check-runs`]: {
      total_count: 1,
      check_runs: [
        { head_sha: sha, name: "CI", app: { id: 42 }, status: "completed", conclusion: "success" },
      ],
    },
    "/repos/example/repo/issues/5": {
      assignees: [],
      labels: [],
      id: 88,
      number: 5,
      state: "open",
      title: "Update minimum",
      user,
      body: "Fix minimum",
    },
    "/repos/example/repo/issues/5/events": [],
    "/repos/example/repo/issues/5/labels": [{ name: "hexybot:watch" }],
    "/repos/example/repo/branches": [],
    "/repos/example/repo/pulls": [],
    "/repos/example/repo/collaborators/maintainer/permission": { permission: "write", user },
    "/repos/example/repo/commits/main": { sha },
    "/repos/example/repo/contents/src/math.js": { type: "file", sha: "c".repeat(40) },
  };
  if (!Object.hasOwn(data, path)) throw Error("Unexpected endpoint");
  return Response.json(data[path]);
};
