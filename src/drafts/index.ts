import { verify } from "./sandbox.ts";
import { type Options, runDraft } from "./workflow.ts";

export async function draft(options: Options): Promise<{ url: string; tree: string }> {
  return runDraft(options, verify);
}
