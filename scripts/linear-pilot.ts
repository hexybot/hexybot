import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { draftSource } from "../src/connectors/source.ts";
import { ticket } from "../src/connectors/ticket.ts";
import { object, requireValue as ok } from "../src/github/rest.ts";

// Linear CLI owns credentials. Only the adapter's fixed read query may leave.
const wire: typeof fetch = async (url, init) => {
  ok(url === "https://api.linear.app/graphql" && init?.method === "POST");
  const { query, variables } = JSON.parse(String(init.body));
  ok(query.startsWith("query Ticket(") && !query.includes("mutation"));
  const data = execFileSync("linear", ["api", "--no-input", "--variable", `id=${variables.id}`], {
    input: query,
    timeout: 10000,
    maxBuffer: 262144,
    stdio: ["pipe", "pipe", "pipe"],
  });
  return new Response(new Uint8Array(data));
};
try {
  const config = object(JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")));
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
  const first = await source.read();
  const second = await source.read();
  ok(first.id === second.id && first.title === row.title && first.body === row.description);
  console.log("Synthetic Linear read and stable private revision verified.");
} catch {
  console.error(
    "Linear pilot could not verify private eligibility, identity or a stable revision.",
  );
  process.exitCode = 1;
}
