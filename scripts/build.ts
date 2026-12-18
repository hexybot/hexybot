import { chmodSync } from "node:fs";
import { build } from "esbuild";

for (const entry of ["action", "cli"]) {
  const outfile = entry === "action" ? "dist/action/index.js" : "dist/cli.js";
  await build({
    entryPoints: [`src/${entry}.ts`],
    platform: "node",
    format: "esm",
    target: "node24",
    packages: "external",
    bundle: true,
    outfile,
    charset: "utf8",
    legalComments: "none",
  });
  if (entry === "cli") chmodSync(outfile, 0o755);
}
