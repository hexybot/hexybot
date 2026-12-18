import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { object, requireValue as ok } from "../src/github/rest.ts";
import { verifyLinear } from "./verify-linear.ts";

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
  const expectPublic = process.argv[3] === "--expect-public-denial";
  ok(process.argv.length === (expectPublic ? 4 : 3));
  await verifyLinear(config, wire, expectPublic);
  console.log(
    expectPublic
      ? "Synthetic Linear read and workspace-visible denial verified."
      : "Synthetic Linear read and stable private revision verified.",
  );
} catch {
  console.error("Linear pilot failed to verify the expected access and ticket identity.");
  process.exitCode = 1;
}
