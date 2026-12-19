import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("Chromium explores controls, checks transitions and identifies visual regressions", {
  skip: !process.env.HEXYBOT_PLAYWRIGHT,
}, async (t) => {
  const path = "../runner/browser.mjs";
  const { inspect } = await import(path);
  const dir = await mkdtemp(join(tmpdir(), "hexy-web-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const html = (color: string) =>
    `<style>body{background:${color}}</style><button onclick="this.textContent='Saved'">Save</button><a href="next.html">Next</a>`;
  await writeFile(join(dir, "index.html"), html("white"));
  await writeFile(join(dir, "next.html"), "<h1>New page</h1>");
  const config = {
    root: dir,
    entry: "index.html",
    width: 480,
    height: 360,
    explore: 4,
    steps: [{ click: "button" }, { expect: "Saved" }],
  };
  const first = await inspect(config);
  // Save becomes Saved in place and is explored once under each label.
  assert.equal(first.explored, 3);
  assert.equal(first.changedControls, 2);
  assert.equal(first.ok, true);
  const compare = { ...config, golden: first.png, visualDiff: true };
  assert.equal((await inspect(compare)).changedPixels, 0);
  await writeFile(join(dir, "index.html"), html("blue"));
  const bad = await inspect(compare);
  assert.equal(bad.ok, false);
  assert.ok(bad.changedPixels > 120000);
  assert.equal(bad.bounds.width, 480);
  assert.ok(Buffer.isBuffer(bad.diffPng));
  await writeFile(
    join(dir, "index.html"),
    '<script>throw Error("private text")</script><div style="width:900px">Overflow</div>',
  );
  const broken = await inspect({ ...config, steps: [] });
  assert.ok(broken.overflow && broken.errors);
  assert.equal(broken.ok, false);
});

test("browser reaches nested controls and reads rendered canvas text without logging it", {
  skip: !process.env.HEXYBOT_PLAYWRIGHT,
}, async (t) => {
  const path = "../runner/browser.mjs";
  const { inspect } = await import(path);
  const root = await mkdtemp(join(tmpdir(), "hexy-canvas-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "index.html"),
    `<canvas width="460" height="120"></canvas><button onclick="this.outerHTML='<button onclick=bad()>Next</button>'">Start</button><script>const c=document.querySelector("canvas").getContext("2d");c.font="bold 48px Arial";c.fillText("ORDER READY",10,75);</script>`,
  );
  const { png, ...report } = await inspect({
    root,
    width: 500,
    height: 340,
    explore: 3,
    ocr: { required: ["ORDER READY"], forbidden: ["Payment failed"] },
  });
  assert.ok(png.length);
  assert.equal(report.textMismatch, false);
  assert.equal(report.explored, 2);
  assert.ok(report.errors);
  assert.doesNotMatch(JSON.stringify(report), /ORDER READY/);
});

test("design capture saves before, after and diff for a mobile regression", {
  skip: !process.env.HEXYBOT_DESIGN_TEST,
}, async (t) => {
  const modulePath = "../runner/design/capture.mjs";
  const { capture, selectScenario } = await import(modulePath);
  const dir = await mkdtemp(join(tmpdir(), "hexy-design-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const base = join(dir, "base"),
    head = join(dir, "head"),
    output = join(dir, "evidence");
  await mkdir(base);
  await mkdir(head);
  const html = (broken: boolean) =>
    `<!DOCTYPE html><html lang="en"><head><title>Preferences</title><script>Object.defineProperty(window, "axe", { value: {} }); ${broken ? 'console.error("Fixture error")' : ""}</script></head><body><main><button style="width:${broken ? 600 : 200}px">${broken ? "" : "Save preferences"}</button></main></body></html>`;
  await writeFile(join(base, "iframe.html"), html(false));
  await writeFile(join(head, "iframe.html"), html(true));
  const config = selectScenario(
    {
      scenarios: {
        button: {
          root: ".",
          story: "controls-button--primary",
          media: { recording: true, trace: true, chart: true },
          width: 375,
          height: 800,
          steps: [{ visible: "main" }],
        },
      },
    },
    "button",
  );
  const report = await capture(config, base, head, output);
  assert.equal(report.before.overflow, false);
  assert.equal(report.after.overflow, true);
  assert.equal(report.before.errors, 0);
  assert.equal(report.after.errors, 1);
  assert.ok(report.changedPixels > 0);
  assert.ok(report.after.accessibility.includes("button-name"));
  assert.deepEqual((await readdir(output)).sort(), [
    "after.png",
    "after.webm",
    "before.png",
    "comparison.svg",
    "diff.png",
    "report.json",
    "trace.zip",
  ]);
  await writeFile(join(head, "iframe.html"), '<main><img src="missing.gif" alt="Fixture"></main>');
  await assert.rejects(
    capture(config, base, head, join(dir, "missing")),
    /Fixture assets could not be loaded/,
  );
});

test("selects approved Storybook stories and retains the legacy preview configuration", async () => {
  const modulePath = "../runner/design/capture.mjs";
  const { selectScenario } = await import(modulePath);
  const fixture = { root: "public", entry: "index.html", width: 375, height: 800, steps: [] };
  assert.deepEqual(selectScenario(fixture, ""), fixture);
  const config = {
    scenarios: {
      mobile: fixture,
      button: {
        ...fixture,
        entry: undefined,
        root: "storybook-static",
        story: "controls-button--primary",
        steps: [{ visible: "button" }],
      },
    },
  };
  assert.equal(selectScenario(config, "mobile").entry, "index.html");
  assert.equal(
    selectScenario(config, "button").entry,
    "iframe.html?id=controls-button--primary&viewMode=story",
  );
  assert.throws(() => selectScenario(config, "constructor"));
  assert.throws(() =>
    selectScenario(
      {
        scenarios: {
          button: { ...config.scenarios.button, steps: [{ click: "button", visible: "button" }] },
        },
      },
      "button",
    ),
  );
  assert.throws(() => selectScenario(config, ""));
  assert.throws(() =>
    selectScenario({ scenarios: { button: { ...config.scenarios.button, steps: [] } } }, "button"),
  );
});
