// The trusted image contains this entry point and the package manager cache.
import { execFileSync } from "node:child_process";
import { cpSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";

const { command, locks } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const cwd = "/tmp/project";
cpSync("/workspace", cwd, { recursive: true, verbatimSymlinks: true });
execFileSync(command[0], command.slice(1), {
  cwd,
  stdio: "ignore",
  timeout: 90000,
  env: {
    ...process.env,
    npm_config_ignore_scripts: "true",
    npm_config_offline: "true",
    YARN_ENABLE_SCRIPTS: "false",
    CARGO_NET_OFFLINE: "true",
    UV_OFFLINE: "1",
  },
});
const output = {};
for (const path of locks) {
  const file = resolve(cwd, path);
  const info = lstatSync(file);
  if (
    !file.startsWith(`${cwd}/`) ||
    realpathSync(file) !== file ||
    !info.isFile() ||
    info.size > 2097152
  )
    throw Error("Unsafe solver output");
  output[path] = readFileSync(file, "base64");
}
process.stdout.write(JSON.stringify(output));
