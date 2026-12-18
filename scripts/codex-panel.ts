import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexPanel, localSubscriptions } from "../src/automation/codex-panel.ts";
import { authenticated } from "../src/automation/dashboard.ts";
import { discoverRepository, setupPage, starterPolicy } from "../src/automation/setup.ts";

if (process.env.CI || process.env.GITHUB_ACTIONS || !process.getuid)
  throw Error("Local POSIX host required.");
let found: ReturnType<typeof discoverRepository> | undefined;
if (process.argv[2]) {
  try {
    found = discoverRepository(process.argv[2], (path) =>
      JSON.parse(
        execFileSync("gh", ["api", "--hostname", "github.com", path], {
          encoding: "utf8",
          timeout: 10000,
          stdio: ["ignore", "pipe", "ignore"],
        }),
      ),
    );
  } catch {
    console.warn("Could not load IDs with GitHub CLI. Enter them manually in setup.");
  }
}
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
const server = createServer({ requestTimeout: 15000 }, (req, res) => {
  if (req.url === "/operator/codex") return panel.handle(req, res);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  const host = `127.0.0.1:${req.socket.localPort}`;
  if (req.headers.host !== host || req.method !== "GET" || !req.url?.startsWith("/operator")) {
    res.writeHead(404).end();
    return;
  }
  if (!authenticated(password, req.headers.authorization)) {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="HexyBot"' }).end();
    return;
  }
  const url = new URL(req.url, `http://${host}`);
  if (url.pathname === "/operator") {
    res
      .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      .end(setupPage(url.searchParams, found));
    return;
  }
  if (url.pathname === "/operator/policy.json") {
    try {
      const policy = starterPolicy(url.searchParams);
      res
        .writeHead(200, {
          "Content-Type": "application/json",
          "Content-Disposition": 'attachment; filename="policy.json"',
        })
        .end(JSON.stringify(policy, null, 2));
    } catch {
      res.writeHead(400).end("Invalid starter policy.");
    }
    return;
  }
  res.writeHead(404).end();
});
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Local listener unavailable.");
  writeFileSync(file, `${password}\n`, { mode: 0o600, flag: "wx" });
  console.log(
    `http://127.0.0.1:${address.port}/operator\nUser operator · Password file ${file}\nCloses in 30 minutes. Up to three live tests.`,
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
