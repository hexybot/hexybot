import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Recovery } from "../connectors/session.ts";
import { digest } from "../core.ts";
import type { Job, Queue } from "./queue.ts";

export function agentRecovery(q: Queue, job: Job, profile: string): Recovery {
  return async (binding, launch) => {
    const key = digest([job.revision, profile, binding]);
    const cwd = await mkdtemp(join(tmpdir(), "hexybot-worker-"));
    try {
      const id = q.agentSession(job, key);
      const response = await launch({
        cwd,
        id,
        save: (value) => {
          q.agentSession(job, key, value);
        },
      });
      q.agentSession(job, key, null);
      return response;
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  };
}
