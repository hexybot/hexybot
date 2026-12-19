// Install next to a pinned Playwright package inside the trusted verifier image.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};
const origin = "https://fixture.invalid";

async function compare(browser, png, golden, visualDiff) {
  // Decode the two PNGs in a clean context, independent of application scripts.
  const page = await browser.newPage();
  const { diff, ...report } = await page.evaluate(
    async ([actual, expected, renderDiff]) => {
      const read = async (data) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const context = canvas.getContext("2d");
        context.drawImage(img, 0, 0);
        return context.getImageData(0, 0, canvas.width, canvas.height);
      };
      const a = await read(actual),
        b = await read(expected);
      if (a.width !== b.width || a.height !== b.height) throw Error("Viewport mismatch");
      let changedPixels = 0,
        left = a.width,
        top = a.height,
        right = -1,
        bottom = -1;
      const pixels = renderDiff ? new ImageData(a.width, a.height) : undefined;
      for (let i = 0; i < a.data.length; i += 4) {
        if (Math.max(...[0, 1, 2, 3].map((c) => Math.abs(a.data[i + c] - b.data[i + c]))) <= 8)
          continue;
        const x = (i / 4) % a.width,
          y = Math.floor(i / 4 / a.width);
        pixels?.data.set([208, 0, 96, 255], i);
        changedPixels++;
        left = Math.min(x, left);
        right = Math.max(x, right);
        top = Math.min(y, top);
        bottom = Math.max(y, bottom);
      }
      let diff;
      if (pixels) {
        const canvas = document.createElement("canvas");
        canvas.width = a.width;
        canvas.height = a.height;
        canvas.getContext("2d").putImageData(pixels, 0, 0);
        diff = canvas.toDataURL("image/png").split(",")[1];
      }
      return {
        diff,
        changedPixels,
        bounds: changedPixels
          ? { left, top, width: right - left + 1, height: bottom - top + 1 }
          : null,
      };
    },
    [png.toString("base64"), golden.toString("base64"), visualDiff],
  );
  return { ...report, ...(diff && { diffPng: Buffer.from(diff, "base64") }) };
}
async function scanAccessibility(page, axePath) {
  const source = await readFile(axePath, "utf8");
  const session = await page.context().newCDPSession(page);
  try {
    const { frameTree } = await session.send("Page.getFrameTree");
    const { executionContextId } = await session.send("Page.createIsolatedWorld", {
      frameId: frameTree.frame.id,
      worldName: "hexybot-accessibility",
    });
    const { result, exceptionDetails } = await session.send("Runtime.evaluate", {
      contextId: executionContextId,
      expression: `${source}\n; (async () => {
        const { violations } = await globalThis.axe.run({ resultTypes: ["violations"] });
        return [...new Set(violations.map(({ id }) => id))].sort();
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const ruleIds = result.value;
    assert(
      !exceptionDetails &&
        Array.isArray(ruleIds) &&
        ruleIds.length <= 200 &&
        ruleIds.every((id) => typeof id === "string" && /^[a-z0-9-]{1,80}$/.test(id)),
      "Accessibility scan failed",
    );
    return ruleIds;
  } finally {
    await session.detach();
  }
}

const engines = ["chromium", "firefox", "webkit"];

function requireIsolation(engine) {
  // Firefox rejects even intercepted fixture navigations in Playwright offline mode.
  if (engine !== "chromium")
    assert(
      process.env.HEXYBOT_BROWSER_ISOLATED === "1",
      "Firefox and WebKit require HEXYBOT_BROWSER_ISOLATED=1",
    );
}

export async function inspect(
  {
    root,
    entry = "index.html",
    steps = [],
    width = 1280,
    height = 800,
    explore = 8,
    golden,
    visualDiff = false,
    axePath,
    strictAssets = false,
    countConsoleErrors = false,
    ocr,
    maxPixels = 0,
  },
  media,
  hooks = {},
  engine = "chromium",
) {
  const dir = await realpath(root);
  assert([width, height].every((n) => Number.isInteger(n) && n >= 240 && n <= 2560));
  assert(
    Number.isInteger(explore) &&
      explore >= 0 &&
      explore <= 32 &&
      steps.length <= 64 &&
      Number.isInteger(maxPixels) &&
      maxPixels >= 0,
  );
  assert(new URL(entry, origin).origin === origin);
  assert(engines.includes(engine));
  requireIsolation(engine);
  const playwright = createRequire(import.meta.url)(process.env.HEXYBOT_PLAYWRIGHT || "playwright");
  const browser = await playwright[engine].launch(
    engine === "chromium"
      ? {
          args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
        }
      : {},
  );
  let errors = 0,
    overflow = false,
    unavailableAssets = 0,
    changedControls = 0;
  const launch = async (captureMedia) => {
    const context = await browser.newContext({
      viewport: { width, height },
      serviceWorkers: "block",
      offline: engine === "webkit",
      reducedMotion: "reduce",
      ...(captureMedia?.recording && { recordVideo: { dir: captureMedia.recording.dir } }),
    });
    if (captureMedia?.trace) await context.tracing.start({ snapshots: true, screenshots: true });
    context.setDefaultTimeout(3500);
    await context.routeWebSocket("**/*", (socket) => socket.close());
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      try {
        const name = decodeURIComponent(url.pathname.slice(1)) || "index.html";
        const type = types[extname(name)];
        assert(
          url.origin === origin &&
            type &&
            route.request().method() === "GET" &&
            !name.split("/").some((x) => x.startsWith(".")),
        );
        const file = await realpath(resolve(dir, name));
        assert(file.startsWith(dir + sep));
        await route.fulfill({ path: file, contentType: type });
      } catch {
        errors++;
        if (url.origin === origin) unavailableAssets++;
        await route.abort().catch(() => {});
      }
    });
    const page = await context.newPage();
    page.on("pageerror", () => errors++);
    page.on("console", (message) => {
      if (countConsoleErrors && message.type() === "error") errors++;
    });
    page.on("popup", (p) => p.close().catch(() => {}));
    await page.goto(new URL(entry, origin).href);
    return page;
  };
  const capture = async (page) => {
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1))
      overflow = true;
    return page.screenshot({ animations: "disabled", caret: "hide", type: "png" });
  };
  try {
    const page = await launch(media);
    await hooks.run?.(page);
    const controls =
      "button:visible,a[href]:visible,[role=button]:visible,input[type=checkbox]:visible,summary:visible";
    const queue = [],
      seen = new Set();
    let explored = 0;
    async function discover(current, trail) {
      if (trail.length >= 5 || queue.length + explored >= explore) return;
      const items = await current
        .locator(controls)
        .evaluateAll((nodes) =>
          nodes
            .slice(0, 32)
            .map((n) => [
              n.tagName,
              n.id,
              n.getAttribute("href"),
              n.getAttribute("onclick"),
              n.getAttribute("aria-label"),
              n.innerText?.trim().slice(0, 128),
            ]),
        );
      for (const [i, item] of items.entries()) {
        const key = JSON.stringify([current.url(), i, item]);
        if (!seen.has(key)) {
          seen.add(key);
          queue.push([...trail, i]);
          if (queue.length + explored >= explore) return;
        }
      }
    }
    await discover(page, []);
    while (queue.length) {
      const trail = queue.shift();
      explored++;
      const probe = await launch();
      try {
        for (const i of trail.slice(0, -1)) {
          await probe.locator(controls).nth(i).click();
          await probe.waitForLoadState();
        }
        const before = await capture(probe);
        const control = probe.locator(controls).nth(trail.at(-1));
        if (await control.isEnabled()) {
          await control.click();
          await probe.waitForLoadState();
          if (!before.equals(await capture(probe))) changedControls++;
          await hooks.observe?.(probe);
          await discover(probe, trail);
        }
      } catch {
        errors++;
      } finally {
        await probe.context().close();
      }
    }
    for (const step of steps) {
      if (step.click) await page.locator(step.click).click();
      else if (step.fill) await page.locator(step.fill).fill(step.value);
      else if (step.expect)
        await page.getByText(step.expect, { exact: true }).first().waitFor({ state: "visible" });
      else if (step.visible) await page.locator(step.visible).waitFor({ state: "visible" });
      else throw Error("Unknown browser step");
    }
    const png = await capture(page);
    assert(!strictAssets || !unavailableAssets, "Fixture assets could not be loaded");
    let textMismatch = false;
    if (ocr) {
      const normalize = (value) =>
        value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
      const actual = normalize(
        execFileSync("tesseract", ["stdin", "stdout", "--psm", "11"], {
          input: png,
          encoding: "utf8",
          stdio: ["pipe", "pipe", "ignore"],
          timeout: 12000,
          maxBuffer: 65536,
        }),
      );
      const required = ocr.required ?? [],
        forbidden = ocr.forbidden ?? [];
      assert(
        required.length + forbidden.length > 0 &&
          [...required, ...forbidden].every((s) => normalize(s)),
      );
      textMismatch =
        required.some((s) => !actual.includes(normalize(s))) ||
        forbidden.some((s) => actual.includes(normalize(s)));
    }
    const accessibility = axePath ? await scanAccessibility(page, axePath) : undefined;
    const diff = golden
      ? await compare(browser, png, golden, visualDiff)
      : { changedPixels: 0, bounds: null };
    if (media?.trace) await page.context().tracing.stop({ path: media.trace });
    if (media?.recording) {
      const video = page.video();
      await page.context().close();
      await video.saveAs(media.recording.file);
    }
    return {
      png,
      ...(accessibility && { accessibility }),
      explored,
      changedControls,
      errors,
      overflow,
      textMismatch,
      ...diff,
      ok: !textMismatch && !errors && !overflow && diff.changedPixels <= maxPixels,
    };
  } finally {
    await browser.close();
  }
}

export async function* runCases(config, workspace, probe = inspect) {
  const { cases, browsers = ["chromium"] } = config;
  const legacy = config.browsers === undefined;
  assert(Array.isArray(cases) && cases.length);
  assert(
    Array.isArray(browsers) &&
      browsers.length &&
      browsers.length <= engines.length &&
      new Set(browsers).size === browsers.length &&
      browsers.every((name) => engines.includes(name)),
  );
  if (probe === inspect) browsers.forEach(requireIsolation);
  const base = await realpath(workspace);
  for (const [caseIndex, scenario] of cases.entries()) {
    const root = await realpath(resolve(base, scenario.root ?? "."));
    assert(root === base || root.startsWith(base + sep));
    const paths = [];
    if (scenario.golden !== undefined) {
      if (typeof scenario.golden === "string") {
        assert(browsers.length === 1);
        paths.push(scenario.golden);
      } else {
        for (const name of browsers) paths.push(scenario.golden[name]);
      }
      assert(paths.every((path) => typeof path === "string" && path.length));
      const files = await Promise.all(paths.map((path) => realpath(path)));
      assert(new Set(files).size === files.length);
    }
    for (const [index, browser] of browsers.entries()) {
      try {
        const { png, diffPng, ...report } = await probe(
          {
            ...scenario,
            root,
            golden: paths.length ? await readFile(paths[index]) : undefined,
          },
          undefined,
          {},
          browser,
        );
        yield legacy ? report : { browser, caseIndex, ...report };
      } catch (error) {
        if (legacy) throw error;
        yield { browser, caseIndex, ok: false, harnessError: true };
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = JSON.parse(await readFile(process.argv[2], "utf8"));
    for await (const report of runCases(config, "/workspace")) {
      console.log(JSON.stringify(report));
      if (report.harnessError) {
        console.error("BrowserHarnessError");
        process.exitCode = 2;
      } else if (!report.ok) {
        console.error(
          report.errors
            ? "BrowserError"
            : report.overflow
              ? "LayoutOverflow"
              : report.textMismatch
                ? "ScreenTextMismatch"
                : "ScreenshotMismatch",
        );
        if (process.exitCode !== 2) process.exitCode = config.regression ? 42 : 1;
      }
    }
  } catch {
    console.error("BrowserHarnessError");
    process.exitCode = 2;
  }
}
