import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function breaker(
  root: string,
  scope: string,
  key: string,
  notify: (message: string) => void,
) {
  const path = join(
    root,
    createHash("sha256")
      .update(JSON.stringify(["jev", scope, key]))
      .digest("hex"),
  );
  function ready() {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const s = lstatSync(root);
    return s.isDirectory() && !(s.mode & 0o077) && s.uid === process.getuid?.();
  }
  function blocked(now: number) {
    try {
      if (!ready()) return false;
      const s = lstatSync(path);
      if (!s.isFile() || s.size > 32) return false;
      const until = Number(readFileSync(path, "utf8"));
      return until > now && until <= now + 300000;
    } catch {
      return false;
    }
  }
  function success() {
    try {
      if (!ready()) return;
      unlinkSync(path);
    } catch {
      return;
    }
    notify("TypeSafe Jev recovered.");
  }
  function fail(now: number) {
    if (blocked(now)) return;
    let persisted = false;
    try {
      if (ready()) {
        try {
          unlinkSync(path);
        } catch {}
        writeFileSync(path, String(now + 300000), { flag: "wx", mode: 0o600 });
        persisted = true;
      }
    } catch {}
    notify(
      "TypeSafe Jev credits or quota exhausted. Continuing without hints." +
        (persisted ? " Pausing Jev for five minutes." : ""),
    );
  }
  return { blocked, success, fail };
}
