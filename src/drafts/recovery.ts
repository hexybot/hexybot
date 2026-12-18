import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { requireValue as ok, positiveId } from "../github/rest.ts";
import type { TeamSteps } from "../teams.ts";
import type { Options } from "./workflow.ts";

type Scope = { repoId: number; run: string; approval: string };
type Entry = { input: string; value: string };
type State = { steps: Record<number, Entry>; patch?: Entry; publishing: boolean };
export type Recovery = { steps: TeamSteps; checkpoint: NonNullable<Options["checkpoint"]> };
export function resume(
  secret: string,
  scope: Scope,
  attempt: number,
  previous: Buffer | undefined,
  write: (data: Buffer) => void,
): Recovery {
  ok(
    /^[a-f0-9]{64}$/.test(secret) &&
      positiveId(scope.repoId) &&
      /^[1-9]\d{0,19}$/.test(scope.run) &&
      /^[a-f0-9]{64}$/.test(scope.approval) &&
      positiveId(attempt) &&
      attempt <= 3,
  );
  const aad = (n: number) =>
    Buffer.from(JSON.stringify(["hexybot-draft-v1", scope.repoId, scope.run, scope.approval, n]));
  const key = Buffer.from(secret, "hex");
  let state: State = { steps: {}, publishing: false };
  if (attempt > 1) {
    ok(previous && previous.length > 28 && previous.length <= 400000);
    const cipher = createDecipheriv("aes-256-gcm", key, previous.subarray(0, 12));
    cipher.setAAD(aad(attempt - 1));
    cipher.setAuthTag(previous.subarray(12, 28));
    state = JSON.parse(
      Buffer.concat([cipher.update(previous.subarray(28)), cipher.final()]).toString("utf8"),
    );
  } else ok(previous === undefined);
  function save() {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad(attempt));
    const body = Buffer.concat([cipher.update(JSON.stringify(state)), cipher.final()]);
    ok(body.length + 28 <= 400000);
    write(Buffer.concat([iv, cipher.getAuthTag(), body]));
  }
  save();
  return {
    steps: {
      read(slot, input) {
        const step = state.steps[slot];
        return step?.input === input ? step.value : undefined;
      },
      save(slot, input, value) {
        ok(!state.publishing && [0, 1, 2].includes(slot) && Buffer.byteLength(value) <= 16384);
        state.steps[slot] = { input, value };
        save();
      },
    },
    checkpoint: {
      fresh: false,
      restore(input) {
        if (!state.patch) return;
        ok(state.patch.input === input);
        return state.patch.value;
      },
      save(value, input) {
        ok(!state.publishing && Buffer.byteLength(value) <= 196608);
        state.patch = { value, input };
        save();
      },
      publishing() {
        state.publishing = true;
        save();
      },
    },
  };
}
