import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const path = "../runner/browser.mjs";
const { runCases } = await import(path);
async function collect(rows: AsyncIterable<{ browser?: string; ok: boolean; overflow?: boolean }>) {
  const values = [];
  for await (const row of rows) values.push(row);
  return values;
}
const browsers = ["chromium", "firefox", "webkit"];

test("browser matrix preserves legacy output and pairs each engine with its own baseline", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "matrix-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of browsers) await writeFile(join(dir, name), name);
  const probe = async (
    { golden }: { golden: Buffer },
    _media: unknown,
    _hooks: unknown,
    engine: string,
  ) => {
    assert.equal(golden.toString(), engine);
    return {
      png: Buffer.from("private"),
      diffPng: Buffer.from("private"),
      ok: engine !== "firefox",
    };
  };
  const golden = Object.fromEntries(browsers.map((name) => [name, join(dir, name)]));
  assert.deepEqual(await collect(runCases({ cases: [{ golden: golden.chromium }] }, dir, probe)), [
    { ok: true },
  ]);
  assert.deepEqual(
    await collect(runCases({ browsers, cases: [{ golden }] }, dir, probe)),
    browsers.map((browser) => ({ browser, caseIndex: 0, ok: browser !== "firefox" })),
  );
});

test("invalid browser selections and incomplete or shared baselines never launch", async () => {
  for (const config of [
    ...[[], null, ["constructor"], ["webkit", "webkit"], "firefox"].map((browsers) => ({
      browsers,
      cases: [{}],
    })),
    ...["same.png", { chromium: "one" }, { chromium: "a", firefox: "b", webkit: "a" }].map(
      (golden) => ({ browsers, cases: [{ golden }] }),
    ),
    { browsers, cases: [{ root: ".." }] },
  ]) {
    let called = false;
    await assert.rejects(
      collect(
        runCases(config, tmpdir(), () => {
          called = true;
          return { ok: true };
        }),
      ),
    );
    assert.equal(called, false);
  }
});

test("installed engines run identical static steps and detect a Firefox-only layout failure", {
  skip: !process.env.HEXYBOT_BROWSER_MATRIX,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "matrix-live-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(
    join(dir, "index.html"),
    `<style>@supports (-moz-appearance:none){body{width:4000px}}</style><button onclick="this.textContent='Saved'">Save</button>`,
  );
  const reports = await collect(
    runCases(
      { browsers, cases: [{ explore: 0, steps: [{ click: "button" }, { expect: "Saved" }] }] },
      dir,
    ),
  );
  assert.deepEqual(
    reports.map((r) => [r.browser, r.ok, r.overflow]),
    [
      ["chromium", true, false],
      ["firefox", false, true],
      ["webkit", true, false],
    ],
  );
});

test("a failed engine launch stays a harness failure and does not hide later results", async () => {
  const rows = await collect(
    runCases(
      { browsers, cases: [{}] },
      tmpdir(),
      (_options: unknown, _media: unknown, _hooks: unknown, engine: string) => {
        if (engine === "firefox") throw Error("private");
        return { ok: engine === "chromium" };
      },
    ),
  );
  assert.deepEqual(rows, [
    { browser: "chromium", caseIndex: 0, ok: true },
    { browser: "firefox", caseIndex: 0, ok: false, harnessError: true },
    { browser: "webkit", caseIndex: 0, ok: false },
  ]);
});
