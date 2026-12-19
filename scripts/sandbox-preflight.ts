import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verify } from "../src/drafts/sandbox.ts";

const image = "node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f";
export async function checkSandbox() {
  const dir = mkdtempSync(join(tmpdir(), "hexy-preflight-"));
  try {
    const root = join(dir, "workspace");
    mkdirSync(root);
    writeFileSync(join(root, "probe"), "hexybot", { mode: 0o644 });
    const inspect = (...args: string[]) =>
      execFileSync(
        "docker",
        ["--config", join(dir, "docker-config"), "--host", "unix:///var/run/docker.sock", ...args],
        { stdio: "ignore", env: { PATH: process.env.PATH }, timeout: 10000 },
      );
    try {
      inspect("info");
    } catch {
      throw Error("Check the Docker CLI and access to the Docker socket at /var/run/docker.sock.");
    }
    try {
      inspect("image", "inspect", image);
    } catch {
      throw Error(`Cannot inspect the pinned image. Run docker pull ${image} on the sandbox host.`);
    }
    try {
      await verify(
        root,
        image,
        [
          "node",
          "-e",
          "if(require('node:fs').readFileSync('/workspace/probe','utf8')!=='hexybot') process.exit(1)",
        ],
        AbortSignal.timeout(30000),
      );
    } catch {
      throw Error(
        "Sandbox probe failed. Check container startup, fixture mount permissions and cleanup.",
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
if (import.meta.main) {
  await checkSandbox();
  console.log("Offline Docker sandbox probe passed.");
}
