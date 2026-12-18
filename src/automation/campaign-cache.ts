import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { digest } from "../core.ts";
import { requireValue as ok } from "../github/rest.ts";
import type { Engine } from "../review.ts";

export function cachedEngine(
  root: string,
  key: string,
  plan: string,
  id: number,
  release: boolean,
  engine: Engine,
): Engine {
  ok(/^[a-f0-9]{64}$/.test(key));
  return async (system, input, signal) => {
    signal.throwIfAborted();
    const context = digest(["campaign-v1", plan, id, system, input]);
    const file = join(root, `${context}.enc`);
    const secret = Buffer.from(key, "hex");
    let saved: Buffer;
    try {
      saved = await readFile(file);
    } catch (error) {
      if (release || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const response = await engine(system, input, signal);
      ok(Buffer.byteLength(response) <= 192 * 1024);
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", secret, iv);
      cipher.setAAD(Buffer.from(context));
      const data = Buffer.concat([cipher.update(response), cipher.final()]);
      await writeFile(file, Buffer.concat([iv, cipher.getAuthTag(), data]), {
        mode: 0o600,
        flag: "wx",
      });
      return response;
    }
    ok(saved.length >= 28 && saved.length <= 192 * 1024 + 28);
    const cipher = createDecipheriv("aes-256-gcm", secret, saved.subarray(0, 12));
    cipher.setAuthTag(saved.subarray(12, 28));
    cipher.setAAD(Buffer.from(context));
    return Buffer.concat([cipher.update(saved.subarray(28)), cipher.final()]).toString("utf8");
  };
}
