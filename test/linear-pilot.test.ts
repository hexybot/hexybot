import assert from "node:assert/strict";
import test from "node:test";
import { verifyLinear } from "../scripts/verify-linear.ts";
import { draftSource } from "../src/connectors/source.ts";

const scope = {
  tenant: "org",
  scope: "team",
  project: "project",
  issue: "ticket",
  states: ["active"],
};
const issue = {
  id: "ticket",
  title: "[Synthetic HexyBot E2E] visibility",
  description: "control",
  team: { id: "team", visibility: "public" },
  project: { id: "project" },
  state: { id: "active", type: "backlog" },
  updatedAt: "2026-01-01T00:00:00Z",
  trashed: false,
  archivedAt: null,
};
function fixture(patch: Partial<typeof issue> = {}): typeof fetch {
  return async () =>
    Response.json({ data: { organization: { id: "org" }, issue: { ...issue, ...patch } } });
}
test("workspace denial requires a successful scoped read and visibility-only control", async () => {
  await verifyLinear(scope, fixture(), true);
  const privateTeam = { team: { id: "team", visibility: "private" } };
  await verifyLinear(scope, fixture(privateTeam), false);
  await assert.rejects(verifyLinear(scope, fixture(), false));
  for (const change of [
    privateTeam,
    { project: { id: "other" } },
    { state: { id: "active", type: "completed" } },
    { state: { id: "other", type: "started" } },
    { title: "Contributor work" },
  ])
    await assert.rejects(verifyLinear(scope, fixture(change), true));
  await assert.rejects(verifyLinear(scope, async () => Response.error(), true));
});

test("workspace-visible Linear intake is an exact opt-in, including on recheck", async () => {
  const read = async (teamVisibility?: unknown, visibility = "public") => {
    const source = draftSource(
      scope.issue,
      {
        HEXYBOT_SOURCE: "linear",
        HEXYBOT_LINEAR_READ: "read",
        HEXYBOT_TRACKERS: JSON.stringify({ linear: { ...scope, teamVisibility } }),
      },
      fixture({ team: { id: "team", visibility } }),
    );
    assert.ok(typeof source !== "number");
    return source.read();
  };
  await assert.rejects(read());
  await assert.rejects(read("private"));
  await assert.rejects(read("public", "private"));
  await assert.rejects(read("unknown", "unknown"));
  await assert.rejects(read(null, "private"));
  const allowed = await read("public");
  assert.equal(allowed.title, issue.title);
  assert.notEqual(allowed.id, (await read(undefined, "private")).id);
});
