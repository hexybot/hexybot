import { readFileSync } from "node:fs";
import { linearDraft, linearDraftDiagnostic } from "../src/linear-draft.ts";

const [, , file, approval] = process.argv;
let phase = "configuration";
try {
  if (!file || process.argv.length > 4) throw new Error();
  const config = JSON.parse(readFileSync(file, "utf8"));
  phase = "preview";
  const result = await linearDraft(config, approval, {
    env: process.env,
    progress: (stage) => {
      phase = stage;
      console.error(stage);
    },
  });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(
    `Linear draft stopped during ${phase}. ${linearDraftDiagnostic(error)} Check GitHub before retrying.`,
  );
  process.exitCode = 1;
}
