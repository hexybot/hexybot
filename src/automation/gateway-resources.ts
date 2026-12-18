import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { requireValue as ok } from "../github/rest.ts";
import type { Queue } from "./queue.ts";

// Hand a released slot directly to the oldest waiter before admitting more work.
export function jobSlots(limit: number) {
  ok(Number.isSafeInteger(limit) && limit > 0);
  let available = limit;
  const waiting: Array<() => void> = [];
  return async function run<T>(task: () => Promise<T>) {
    if (available) available--;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else available++;
    }
  };
}

// Queue transactions are synchronous. Resolve the handle on each use, never
// retain a statement or handle across an await.
export class DatabasePool {
  private readonly open = new Map<string, { db: DatabaseSync; used: number }>();
  private readonly limit: number;
  private readonly idle: number;
  constructor(limit: number, minutes: number) {
    ok(Number.isSafeInteger(limit) && limit > 0 && Number.isSafeInteger(minutes) && minutes > 0);
    this.limit = limit;
    this.idle = minutes * 60000;
  }
  get size() {
    return this.open.size;
  }
  close(file: string) {
    const entry = this.open.get(file);
    if (entry) {
      entry.db.close();
      this.open.delete(file);
    }
  }
  evict(now = Date.now()) {
    for (const [file, entry] of this.open) {
      if (now - entry.used < this.idle) break;
      if (!entry.db.isTransaction) this.close(file);
    }
  }
  get(file: string) {
    let entry = this.open.get(file);
    if (entry) this.open.delete(file);
    else {
      if (this.size >= this.limit) {
        const oldest = Array.from(this.open).find(([, item]) => !item.db.isTransaction);
        ok(oldest);
        this.close(oldest[0]);
      }
      const db = new DatabaseSync(file);
      try {
        db.exec("PRAGMA busy_timeout=5000;");
      } catch (error) {
        db.close();
        throw error;
      }
      entry = { db, used: 0 };
    }
    entry.used = Date.now();
    this.open.set(file, entry);
    return entry.db;
  }
}

// External CLI writes may land in either the main database or its WAL.
export function wakeQueue(q: Queue, file: string) {
  function stamp() {
    const main = statSync(file, { bigint: true });
    const wal = statSync(`${file}-wal`, { bigint: true, throwIfNoEntry: false });
    return `${main.mtimeNs}:${wal?.size ? wal.mtimeNs : ""}`;
  }
  let previous = "";
  let next = Infinity;
  function scan() {
    const before = stamp();
    const row = q.db
      .prepare(
        "SELECT min(until) AS due FROM work WHERE tenant=? AND (status='running' OR (status='queued' AND revision=?))",
      )
      .get(q.p.tenant, q.p.revision);
    next = row?.due == null || q.stopped() ? Infinity : Number(row.due);
    previous = before;
  }
  scan();
  return () => {
    try {
      if (previous !== stamp()) scan();
      return next <= Date.now();
    } catch {
      console.error("Could not inspect repository queue. Will retry.");
      return false;
    }
  };
}
