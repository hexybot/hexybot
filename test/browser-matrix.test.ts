import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

const path = "../runner/browser.mjs";
const { runCases } = await import(path);
async function collect(
  rows: AsyncIterable<{
    browser?: string;
    ok: boolean;
    overflow?: boolean;
    changedPixels?: number;
  }>,
) {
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
  await assert.rejects(
    collect(
      runCases(
        { browsers, cases: [{ golden: { ...golden, webkit: golden.chromium } }] },
        dir,
        () => ({ ok: true }),
      ),
    ),
    { code: "ERR_ASSERTION" },
  );
  assert.deepEqual(
    await collect(runCases({ browsers: ["chromium"], cases: [{ golden }] }, dir, probe)),
    [{ browser: "chromium", caseIndex: 0, ok: true }],
  );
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
    ...["same.png", { chromium: "one" }].map((golden) => ({ browsers, cases: [{ golden }] })),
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

function useTrustedFixture(t: TestContext) {
  // Simulate the operator setting only for this test's trusted inline fixture.
  const previous = process.env.HEXYBOT_BROWSER_ISOLATED;
  t.after(() => {
    if (previous === undefined) delete process.env.HEXYBOT_BROWSER_ISOLATED;
    else process.env.HEXYBOT_BROWSER_ISOLATED = previous;
  });
  process.env.HEXYBOT_BROWSER_ISOLATED = "1";
}

test("installed engines run identical static steps and detect a Firefox-only layout failure", {
  skip: !process.env.HEXYBOT_BROWSER_MATRIX,
}, async (t) => {
  useTrustedFixture(t);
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

test("WebKit starts offline and still loads local fixture scripts", {
  skip: !process.env.HEXYBOT_BROWSER_MATRIX,
}, async (t) => {
  useTrustedFixture(t);
  const dir = await mkdtemp(join(tmpdir(), "matrix-offline-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "index.html"), '<body><script src="fixture.js"></script></body>');
  await writeFile(
    join(dir, "fixture.js"),
    'if (navigator.onLine) throw Error("online"); document.body.textContent = "Offline fixture";',
  );
  const reports = await collect(
    runCases(
      {
        browsers: ["webkit"],
        cases: [{ explore: 0, steps: [{ expect: "Offline fixture" }] }],
      },
      dir,
    ),
  );
  assert.deepEqual(
    reports.map((r) => [r.browser, r.ok]),
    [["webkit", true]],
  );
});

test("Non-Chromium verification requires an explicit host isolation guarantee", async (t) => {
  const previous = process.env.HEXYBOT_BROWSER_ISOLATED;
  t.after(() => {
    if (previous === undefined) delete process.env.HEXYBOT_BROWSER_ISOLATED;
    else process.env.HEXYBOT_BROWSER_ISOLATED = previous;
  });
  const { inspect } = await import(path);
  for (const value of [undefined, "false", "0"]) {
    if (value === undefined) delete process.env.HEXYBOT_BROWSER_ISOLATED;
    else process.env.HEXYBOT_BROWSER_ISOLATED = value;
    await assert.rejects(
      collect(runCases({ browsers, cases: [{}] }, tmpdir())),
      /HEXYBOT_BROWSER_ISOLATED/,
    );
    for (const engine of ["webkit", "firefox"])
      await assert.rejects(
        inspect({ root: tmpdir() }, undefined, {}, engine),
        /HEXYBOT_BROWSER_ISOLATED/,
      );
  }
});

test("each engine compares its own unchanged and recolored screenshots", {
  skip: !process.env.HEXYBOT_BROWSER_MATRIX,
}, async (t) => {
  useTrustedFixture(t);
  const { inspect } = await import(path);
  const dir = await mkdtemp(join(tmpdir(), "matrix-pixels-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const render = (color: string) =>
    writeFile(join(dir, "index.html"), `<style>body{background:${color}}</style>`);
  await render("white");
  const options = { explore: 0, width: 320, height: 240 };
  const golden: Record<string, string> = {};
  for (const engine of browsers) {
    const { png } = await inspect({ ...options, root: dir }, undefined, {}, engine);
    golden[engine] = join(dir, engine + ".png");
    await writeFile(join(dir, engine + ".png"), png);
  }
  for (const color of ["white", "blue"]) {
    await render(color);
    const rows = await collect(runCases({ browsers, cases: [{ ...options, golden }] }, dir));
    assert.deepEqual(
      rows.map((r) => [r.browser, r.ok, r.changedPixels, r.overflow]),
      browsers.map((engine) => [
        engine,
        color === "white",
        color === "white" ? 0 : 320 * 240,
        false,
      ]),
    );
  }
});
