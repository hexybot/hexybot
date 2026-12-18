import { readFileSync } from "node:fs";
import { releaseEvidence } from "../src/governance.ts";

try {
  const outcome = await releaseEvidence(
    JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")),
    process.env.GH_TOKEN ?? "",
  );
  console.log(outcome);
  if (outcome !== "success") process.exitCode = 2;
} catch {
  console.error("Release evidence unavailable or inconsistent.");
  process.exitCode = 1;
}
