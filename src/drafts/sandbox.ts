import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

export type Verify = (
  root: string,
  image: string,
  check: string[],
  signal: AbortSignal,
) => Promise<void>;

export class RegressionObserved extends Error {}

function docker(args: string[], signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      env: { PATH: process.env.PATH },
      stdio: "ignore",
      signal,
      killSignal: "SIGKILL",
    });
    let failed = false;
    child.once("error", () => {
      failed = true;
    });
    child.once("close", (code) => {
      if (!failed && code === 42) reject(new RegressionObserved());
      else if (failed || code !== 0) reject(new Error("Docker sandbox command failed."));
      else resolve();
    });
  });
}

export const verify: Verify = async (root, image, [command, ...args], signal) => {
  if (!command || /[,\r\n]/.test(root)) throw new Error("Invalid sandbox command or mount.");
  const name = `hexybot-${randomUUID()}`;
  const config = `${root}/../docker-config`;
  const options = ["--config", config, "--host", "unix:///var/run/docker.sock"];
  try {
    await docker(
      [
        ...options,
        "run",
        "--name",
        name,
        "--pull=never",
        "--network=none",
        "--log-driver=none",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--user=65534:65534",
        "--pids-limit=128",
        "--memory=512m",
        "--memory-swap=512m",
        "--cpus=1",
        "--tmpfs",
        "/tmp:rw,nosuid,nodev,size=64m",
        "--env",
        "HOME=/tmp",
        "--mount",
        `type=bind,src=${root},dst=/workspace,readonly`,
        "--workdir=/workspace",
        "--entrypoint",
        command,
        image,
        ...args,
      ],
      AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
    );
  } finally {
    await docker([...options, "rm", "-f", "-v", name], AbortSignal.timeout(10_000));
  }
};
