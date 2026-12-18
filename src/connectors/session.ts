import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { digest } from "../core.ts";

export type Session = { cwd: string; id?: string; save: (id: string) => void };

function privateDir(path: string) {
  mkdirSync(path, { mode: 0o700, recursive: true });
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
    throw new Error("Unsafe session directory.");
  return path;
}

// A separate SQLite lock is released by the OS even on abrupt termination.
// The reference must be durable before the first prompt, outside that transaction.
export type Recovery = (
  binding: string,
  launch: (session: Session) => Promise<string>,
) => Promise<string>;
export async function withSession<T>(
  name: string,
  restart: boolean,
  run: (invoke: Recovery) => Promise<T>,
): Promise<T> {
  if (!process.getuid || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name))
    throw new Error("Invalid local session.");
  const root = privateDir(join(homedir(), ".hexybot"));
  const dir = privateDir(join(privateDir(join(root, "acp")), digest([process.cwd(), name])));
  const lockPath = join(dir, "lock.sqlite");
  const meta = lstatSync(lockPath, { throwIfNoEntry: false });
  if (meta && (!meta.isFile() || meta.uid !== process.getuid() || meta.nlink !== 1))
    throw new Error();
  const lock = new DatabaseSync(lockPath);
  const file = join(dir, "reference.json");

  try {
    lock.exec("BEGIN IMMEDIATE");
    if (restart) rmSync(file, { force: true });
    const result = await run(async (binding, launch) => {
      let id: string | undefined;
      let workspace = randomUUID().toString();
      const info = lstatSync(file, { throwIfNoEntry: false });
      if (info) {
        if (
          !info.isFile() ||
          info.uid !== process.getuid?.() ||
          (info.mode & 0o077) !== 0 ||
          info.size > 16384
        )
          throw new Error();
        const saved = JSON.parse(readFileSync(file, "utf8"));
        if (
          saved.binding !== binding ||
          typeof saved.workspace !== "string" ||
          !/^[a-f0-9-]{36}$/.test(saved.workspace) ||
          typeof saved.id !== "string" ||
          !saved.id
        )
          throw new Error("Session inputs changed.");
        id = saved.id;
        workspace = saved.workspace;
      }
      const cwd = join(dir, workspace);
      rmSync(cwd, { recursive: true, force: true });
      mkdirSync(cwd, { mode: 0o700 });
      try {
        return await launch({
          cwd,
          id,
          save(value) {
            const data = JSON.stringify({ binding, workspace, id: value });
            if (Buffer.byteLength(data) > 16384) throw new Error();
            const temp = join(dir, `${randomUUID()}.tmp`);
            writeFileSync(temp, data, { flag: "wx", mode: 0o600, flush: true });
            renameSync(temp, file);
          },
        });
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    });
    rmSync(file, { force: true });
    return result;
  } finally {
    lock.close();
  }
}
