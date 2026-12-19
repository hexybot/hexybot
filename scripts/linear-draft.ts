import { readFileSync } from "node:fs";
import { linearDraft } from "../src/linear-draft.ts";

const [, , file, approval] = process.argv;
let phase = "preview";
try {
  if (!file || process.argv.length > 4) throw new Error();
  const config = JSON.parse(readFileSync(file, "utf8"));
  const result = await linearDraft(config, approval, {
    env: process.env,
    progress: (stage) => {
      phase = stage;
      console.error(stage);
    },
  });
  console.log(JSON.stringify(result, null, 2));
} catch {
  console.error(
    `Linear draft stopped during ${phase}. Check the private settings, access, ticket revision and verifier before retrying.`,
  );
  process.exitCode = 1;
}
