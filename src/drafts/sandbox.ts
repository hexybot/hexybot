import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

export type Verify = (
  root: string,
  image: string,
  check: string[],
  signal: AbortSignal,
) => Promise<void>;

export class RegressionObserved extends Error {}

export class BuildFailure extends Error {
  readonly #output: string;
  private readonly code: 1 | 2;
  constructor(code: 1 | 2, output: string) {
    super("Sandbox check failed.");
    this.code = code;
    this.#output = output.slice(0, 32768);
  }
  describe(allowed: Set<string>) {
    const notes = new Set<string>();
    for (const line of this.#output.split("\n")) {
      const category =
        /^\s*(ScreenTextMismatch|ScreenshotMismatch|BrowserError|LayoutOverflow|AssertionError|TypeError|SyntaxError|ReferenceError|RangeError|ValueError|ImportError|ModuleNotFoundError|KeyError|IndexError|NameError|TimeoutError|RuntimeError|AttributeError|IndentationError|ZeroDivisionError|ERR_ASSERTION)\b/.exec(
          line,
        )?.[1];
      if (category) notes.add(category);
      const hit =
        /^(?:\.\/|\/workspace\/)?([\w./-]+)(?:\(|:)(\d{1,6})[, :]\d{1,6}\)?:?\s*(?:error )?(TS\d{3,5}|E\d{3,4})\b/.exec(
          line,
        );
      if (hit?.[1] && allowed.has(hit[1])) notes.add(`${hit[3]} at ${hit[1]}:${hit[2]}`);
      if (notes.size === 8) break;
    }
    return `Build exited ${this.code}. ${[...notes].join(", ")}`.trim();
  }
}

function docker(
  args: string[],
  signal: AbortSignal,
  capture = false,
  result = false,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      env: { PATH: process.env.PATH },
      stdio: capture ? ["ignore", "pipe", "pipe"] : "ignore",
      signal,
      killSignal: "SIGKILL",
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream?.on("data", (chunk: Buffer) => {
        if (result && stream !== child.stdout) return;
        const limit = result ? 8 * 1024 * 1024 : 32768;
        if (output.length <= limit) output += chunk.toString("utf8", 0, limit + 1 - output.length);
      });
    let failed = false;
    child.once("error", () => {
      failed = true;
    });
    child.once("close", (code) => {
      if (signal.aborted) reject(signal.reason);
      else if (!failed && code === 42) reject(new RegressionObserved());
      else if (capture && !failed && (code === 1 || code === 2))
        reject(new BuildFailure(code, output));
      else if (failed || code !== 0) reject(new Error("Docker sandbox command failed."));
      else if (result && output.length > 8 * 1024 * 1024)
        reject(new Error("Solver result too large."));
      else resolve(output);
    });
  });
}

export const verify: Verify = async (root, image, check, signal) => {
  await run(root, image, check, signal, false);
};
export function sandboxOutput(root: string, image: string, check: string[], signal: AbortSignal) {
  return run(root, image, check, signal, true);
}
async function run(
  root: string,
  image: string,
  [command, ...args]: string[],
  signal: AbortSignal,
  result: boolean,
) {
  if (!command || /[,\r\n]/.test(root)) throw new Error("Invalid sandbox command or mount.");
  const name = `hexybot-${randomUUID()}`;
  const config = `${root}/../docker-config`;
  const options = ["--config", config, "--host", "unix:///var/run/docker.sock"];
  try {
    return await docker(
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
      true,
      result,
    );
  } finally {
    await docker([...options, "rm", "-f", "-v", name], AbortSignal.timeout(10_000));
  }
}
