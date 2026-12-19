import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { relative, resolve, sep } from "node:path";
import { inspect } from "../browser.mjs";

const require = createRequire(import.meta.url);

export function selectScenario(config, name) {
  assert(config && typeof config === "object" && !Array.isArray(config));
  if (!Object.hasOwn(config, "scenarios")) {
    assert(!name, "This configuration has no named scenarios");
    return config;
  }
  assert(/^[a-z0-9][a-z0-9-]{0,39}$/.test(name), "Select an approved design scenario");
  const { scenarios } = config;
  assert(scenarios && typeof scenarios === "object" && Object.hasOwn(scenarios, name));
  const scenario = scenarios[name];
  assert(scenario && typeof scenario === "object" && !Array.isArray(scenario));
  if (!Object.hasOwn(scenario, "story")) return scenario;
  const { story, steps } = scenario;
  assert(typeof story === "string" && /^[a-z0-9][a-z0-9-]{0,159}$/.test(story));
  assert(scenario.entry === undefined, "Set either a story ID or a preview entry");
  assert(
    Array.isArray(steps) &&
      steps.some((step) => step && !step.click && !step.fill && (step.visible || step.expect)),
    "Storybook requires a visible story assertion",
  );
  return { ...scenario, entry: `iframe.html?id=${story}&viewMode=story` };
}

function comparisonChart(before, after) {
  const metrics = [
    ["Browser errors", before.errors, after.errors],
    ["Accessibility rule IDs", before.accessibility.length, after.accessibility.length],
  ];
  const rows = metrics.map(([label, base, head], index) => {
    const y = 48 + index * 76;
    const length = (value) => (value / Math.max(1, base, head)) * 215;
    return `<text x="16" y="${y}">${label}</text>
      <text x="16" y="${y + 20}">Base ${base}</text>
      <rect x="104" y="${y + 8}" width="${length(base)}" height="14" fill="#475569"/>
      <text x="16" y="${y + 40}">Head ${head}</text>
      <rect x="104" y="${y + 28}" width="${length(head)}" height="14" fill="#0f766e"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="344" height="192" role="img"
    aria-label="Design review observations for base and head">
    <rect width="344" height="192" fill="white"/>
    <g font-family="sans-serif" font-size="14" fill="#1e293b">
      <text x="16" y="24" font-weight="bold">Design review observations</text>
      ${rows.join("\n")}
    </g>
  </svg>`;
}

export async function capture(config, baseDir, headDir, output, source) {
  const { root, entry, width, height, steps } = config;
  assert(typeof root === "string" && typeof entry === "string");
  assert(Number.isInteger(width) && Number.isInteger(height));
  assert(Array.isArray(steps));
  const roots = await Promise.all(
    [baseDir, headDir].map(async (directory) => {
      const checkout = await realpath(directory);
      const path = await realpath(resolve(checkout, root));
      const local = relative(checkout, path);
      assert(local !== ".." && !local.startsWith(`..${sep}`));
      return path;
    }),
  );
  const options = {
    entry,
    width,
    height,
    steps,
    explore: 0,
    strictAssets: true,
    countConsoleErrors: true,
    axePath: require.resolve("axe-core/axe.min.js"),
  };
  const { media = {} } = config;
  assert(
    media &&
      typeof media === "object" &&
      !Array.isArray(media) &&
      Object.entries(media).every(
        ([key, value]) =>
          ["recording", "trace", "chart"].includes(key) && typeof value === "boolean",
      ),
  );
  const { png: beforePng, ...before } = await inspect({ ...options, root: roots[0] });
  const temp =
    media.recording || media.trace ? await mkdtemp(resolve(tmpdir(), "hexy-design-")) : undefined;
  try {
    const recording =
      temp && media.recording
        ? { dir: resolve(temp, "recordings"), file: resolve(temp, "after.webm") }
        : undefined;
    const trace = temp && media.trace ? resolve(temp, "trace.zip") : undefined;
    const {
      png: afterPng,
      diffPng,
      ...after
    } = await inspect(
      {
        ...options,
        root: roots[1],
        golden: beforePng,
        visualDiff: true,
      },
      { recording, trace },
    );
    const extras = [
      ...(recording ? ["after.webm"] : []),
      ...(trace ? ["trace.zip"] : []),
      ...(media.chart ? ["comparison.svg"] : []),
    ];
    const report = {
      version: 1,
      source,
      width,
      height,
      before,
      after,
      changedPixels: after.changedPixels,
      ...(extras.length && { files: extras }),
    };
    await mkdir(output);
    await Promise.all([
      writeFile(resolve(output, "before.png"), beforePng),
      writeFile(resolve(output, "after.png"), afterPng),
      writeFile(resolve(output, "diff.png"), diffPng),
      writeFile(resolve(output, "report.json"), JSON.stringify(report, null, 2)),
      ...(recording ? [copyFile(recording.file, resolve(output, "after.webm"))] : []),
      ...(trace ? [copyFile(trace, resolve(output, "trace.zip"))] : []),
      ...(media.chart
        ? [writeFile(resolve(output, "comparison.svg"), comparisonChart(before, after))]
        : []),
    ]);
    return report;
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) {
  try {
    const [config, base, head, output] = process.argv.slice(2);
    process.env.HEXYBOT_PLAYWRIGHT = require.resolve("playwright");
    const name = process.env.DESIGN_SCENARIO ?? "";
    const scenario = selectScenario(JSON.parse(await readFile(config, "utf8")), name);
    const report = await capture(scenario, base, head, output, {
      scenario: name,
      pull: process.env.DESIGN_PULL === undefined ? undefined : Number(process.env.DESIGN_PULL),
      base: process.env.DESIGN_BASE,
      head: process.env.DESIGN_EXPECTED_HEAD,
      run: Number(process.env.GITHUB_RUN_ID),
      attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
    });
    await writeFile(process.env.GITHUB_OUTPUT, `report=${JSON.stringify(report)}\n`, { flag: "a" });
  } catch {
    console.error(
      "Design evidence capture failed. Check the scenario, fixture paths and browser setup.",
    );
    process.exitCode = 1;
  }
}
