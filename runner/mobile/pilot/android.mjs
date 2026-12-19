import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const app = "org.hexybot.checkoutpilot";
const dump = "/data/local/tmp/hexybot-checkout-pilot.xml";

export function androidReplays(device, dir) {
  const adb = (...args) =>
    execFileSync("adb", ["-s", device, ...args], { timeout: 30_000, maxBuffer: 12 * 1024 * 1024 });
  const appNodes = () => {
    adb("shell", "rm", "-f", dump);
    adb("shell", "uiautomator", "dump", dump);
    const xml = adb("exec-out", "cat", dump).toString("utf8");
    return (xml.match(/<node\b[^>]*>/g) ?? []).filter((node) => node.includes(`package="${app}"`));
  };
  const screenshot = (name) => {
    const png = adb("exec-out", "screencap", "-p");
    if (png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
      throw Error("Android screencap did not return PNG evidence");
    }
    writeFileSync(join(dir, name), png);
  };
  const text = (nodes, label) => nodes.find((node) => node.includes(`text="${label}"`));

  try {
    return [1, 2].map((repeat) => {
      adb("shell", "am", "start", "-S", "-W", "-n", `${app}/.Checkout`);
      const nodes = appNodes();
      if (!text(nodes, "Checkout")) return { captured: false, passed: false, missing: false };
      screenshot(`checkout-${repeat}.png`);
      const button = text(nodes, "Place order");
      if (!button) return { captured: true, passed: false, missing: true };
      const bounds = button.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bounds) return { captured: true, passed: false, missing: false };
      const [, left, top, right, bottom] = bounds.map(Number);
      adb(
        "shell",
        "input",
        "tap",
        String(Math.floor((left + right) / 2)),
        String(Math.floor((top + bottom) / 2)),
      );
      const passed = Boolean(text(appNodes(), "Order confirmed"));
      if (passed) screenshot(`confirmed-${repeat}.png`);
      return { captured: true, passed, missing: false };
    });
  } finally {
    adb("shell", "rm", "-f", dump);
  }
}
