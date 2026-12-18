import assert from "node:assert/strict";
import { draftSource } from "../src/connectors/source.ts";
import { ticket } from "../src/connectors/ticket.ts";
import { requireValue as ok } from "../src/github/rest.ts";

export async function verifyLinear(
  config: Record<string, unknown>,
  wire: typeof fetch,
  expectPublic: boolean,
) {
  const { tenant, scope, project, states, issue } = config;
  ok(typeof issue === "string" && typeof project === "string" && project.length);
  const linear = { tenant, scope, project, states };
  const env = {
    HEXYBOT_SOURCE: "linear",
    HEXYBOT_LINEAR_READ: "cli-managed-credential",
    HEXYBOT_TRACKERS: JSON.stringify({ linear }),
  };
  const row = await ticket(
    { ...linear, provider: "linear", tokenEnv: "HEXYBOT_LINEAR_READ" },
    { id: issue },
    env,
    wire,
  );
  ok(row.id === issue && row.title.startsWith("[Synthetic HexyBot E2E]"));
  const source = draftSource(issue, env, wire);
  ok(typeof source !== "number");
  if (expectPublic) {
    let snapshot: Response | undefined;
    const probe = draftSource(issue, env, async (url, init) => {
      const response = await wire(url, init);
      snapshot = response.clone();
      return response;
    });
    ok(typeof probe !== "number");
    await assert.rejects(probe.read(), /Connector identity mismatch/);
    ok(snapshot);
    const payload = await snapshot.json();
    ok(payload.data.issue.team.visibility === "public");
    // Only the local copy changes. Never send it to Linear or a draft worker.
    payload.data.issue.team.visibility = "private";
    const control = draftSource(issue, env, async () => Response.json(payload));
    ok(typeof control !== "number");
    const replay = await control.read();
    ok(replay.title === row.title && replay.body === row.description);
    return;
  }
  const first = await source.read();
  const second = await source.read();
  ok(first.id === second.id && first.title === row.title && first.body === row.description);
}
