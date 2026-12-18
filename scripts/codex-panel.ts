import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexPanel, localSubscriptions } from "../src/automation/codex-panel.ts";

if (process.env.CI || process.env.GITHUB_ACTIONS || !process.getuid)
  throw Error("Local POSIX host required.");
const password = randomBytes(24).toString("hex");
const dir = mkdtempSync(join(tmpdir(), "hexy-panel-"));
const file = join(dir, "operator.txt");
process.on("exit", () => rmSync(dir, { force: true, recursive: true }));
let tests = 0;
const entries = localSubscriptions(() => {
  if (tests >= 3) throw Error("Test limit reached.");
  tests++;
});
const panel = codexPanel(password, entries, () => true, true);
const server = createServer({ requestTimeout: 15000 }, panel.handle);
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Local listener unavailable.");
  writeFileSync(file, `${password}\n`, { mode: 0o600, flag: "wx" });
  console.log(
    `http://127.0.0.1:${address.port}/operator/codex\nUser operator · Password file ${file}\nCloses in 30 minutes. Up to three live tests.`,
  );
});
function stop() {
  panel.close();
  server.close();
  server.closeAllConnections();
  clearTimeout(timeout);
}
const timeout = setTimeout(stop, 30 * 60 * 1000);
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
