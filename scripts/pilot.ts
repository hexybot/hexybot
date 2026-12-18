import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  writeSync,
} from "node:fs";
import { load } from "../src/commands.ts";
import { pilot } from "../src/pilot.ts";
import { syntheticReview } from "../src/pilot-review.ts";

const [config, receipt, confirm] = process.argv.slice(2);
const recover = confirm === "--recover";
if (
  !config ||
  !receipt ||
  (!recover && confirm !== "--create-and-close" && confirm !== "--review-and-close")
)
  throw Error("Supply trusted config, a new receipt path and --create-and-close");
const file = openSync(
  receipt,
  recover ? constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW : "wx",
  0o600,
);
try {
  let previous: unknown;
  if (recover) {
    const stat = fstatSync(file);
    if (
      !stat.isFile() ||
      stat.size > 1048576 ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0
    )
      throw Error();
    const rows = readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
    const created = rows.filter((r) => r.stage === "created");
    if (
      created.length !== 1 ||
      rows[0]?.stage !== "starting" ||
      rows.some((r) => r.run !== created[0].run) ||
      rows.some((r) => r.clean === true)
    )
      throw Error();
    previous = created[0];
  }
  const result = await pilot(
    load(config),
    process.env.GH_TOKEN ?? "",
    fetch,
    (row) => {
      writeSync(file, `${JSON.stringify(row)}\n`);
      fsyncSync(file);
    },
    confirm === "--review-and-close"
      ? syntheticReview(load(config), process.env.GH_TOKEN ?? "")
      : undefined,
    previous,
  );
  console.log(JSON.stringify(result));
  if ((!recover && !result.verified) || !result.clean) process.exitCode = 1;
} catch {
  console.error(
    "Pilot incomplete. Check the private receipt and repository before attempting another run.",
  );
  process.exitCode = 1;
} finally {
  closeSync(file);
}
