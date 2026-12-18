import { closeSync, fsyncSync, openSync, writeSync } from "node:fs";
import { load } from "../src/commands.ts";
import { pilot } from "../src/pilot.ts";

const [config, receipt, confirm] = process.argv.slice(2);
if (!config || !receipt || confirm !== "--create-and-close")
  throw Error("Supply trusted config, a new receipt path and --create-and-close");
const file = openSync(receipt, "wx", 0o600);
try {
  const result = await pilot(load(config), process.env.GH_TOKEN ?? "", fetch, (row) => {
    writeSync(file, `${JSON.stringify(row)}\n`);
    fsyncSync(file);
  });
  console.log(JSON.stringify(result));
  if (!result.verified || !result.clean) process.exitCode = 1;
} catch {
  console.error(
    "Pilot incomplete. Check the private receipt and repository before attempting another run.",
  );
  process.exitCode = 1;
} finally {
  closeSync(file);
}
