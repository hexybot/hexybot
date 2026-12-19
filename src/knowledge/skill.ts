import { parse } from "yaml";
import { object, requireValue as ok } from "../github/rest.ts";
import { skillText } from "./policy.ts";

// Import once, then approve the resulting text in operator policy. No discovery,
// filesystem references, command expansion, hooks or tool grants at runtime.
export function importSkill(text: string) {
  ok(Buffer.byteLength(text) <= 16384);
  const parts = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  ok(parts?.[1] && parts[2]);
  const front = object(parse(parts[1], { maxAliasCount: 0, logLevel: "silent" }));
  ok(
    Object.keys(front).every((k) =>
      ["name", "description", "license", "metadata", "compatibility"].includes(k),
    ),
  );
  return skillText(front.name, front.description, parts[2].trim());
}
