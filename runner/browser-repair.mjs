import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { inspect } from "./browser.mjs";

const text = (value) =>
  typeof value === "string" &&
  value.trim() === value &&
  value.length > 0 &&
  value.length <= 200 &&
  !/[\r\n\0]/.test(value);
const relative = (value) =>
  text(value) && value.split("/").every((part) => /^[\w-][\w.-]*$/.test(part));

export function validate({ root, entry, steps, output, initial, actual, expected }) {
  assert(root === "." || relative(root));
  assert(relative(entry) && entry.endsWith(".html"));
  assert(Array.isArray(steps) && steps.length > 0 && steps.length <= 8 && steps.every(text));
  assert(
    [output, initial, actual, expected].every(text) &&
      new Set([initial, actual, expected]).size === 3,
  );
}

// Only an operator-supplied scenario in the pinned verifier can name a regression.
export async function probe(workspace, scenario) {
  validate(scenario);
  const { entry, steps, output, initial, actual, expected } = scenario;
  const base = await realpath(workspace);
  const root = await realpath(resolve(base, scenario.root));
  assert(root === base || root.startsWith(base + sep));
  const results = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const report = await inspect(
      { root, entry, explore: 0, strictAssets: true, countConsoleErrors: true },
      undefined,
      {
        async run(page) {
          const click = (name) => page.getByRole("button", { name, exact: true }).click();
          for (const name of steps.slice(0, -1)) await click(name);
          const target = page.locator(output);
          await target.waitFor({ state: "visible" });
          assert((await target.innerText()).trim() === initial);
          await click(steps.at(-1));
          const deadline = performance.now() + 3500;
          let value;
          let unchangedSince = performance.now();
          do {
            await delay(50);
            await target.waitFor({ state: "visible" });
            const current = (await target.innerText()).trim();
            if (current !== value) unchangedSince = performance.now();
            value = current;
          } while (performance.now() < deadline);
          assert(deadline - unchangedSince >= 500);
          assert(value === actual || value === expected);
          results.push(value === actual ? 42 : 0);
        },
      },
    );
    assert(report.ok);
  }
  assert(results.length === 2 && results[0] === results[1]);
  return results[0];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await probe("/workspace", JSON.parse(process.argv[2]));
  } catch {
    console.error("Browser repair blocked: invalid scenario, failed page or unconfirmed outcome");
    process.exitCode = 3;
  }
}
