import { object, requireValue as ok, sameName } from "./rest.ts";

function assignments(source: string, paths: string[]) {
  const rules = source
    .split(/\r?\n/)
    .map((s) => s.split("#")[0]?.trim())
    .filter(Boolean)
    .map((s) => s?.split(/\s+/) ?? []);
  const assigned = new Map<string, string[]>();
  for (const [pattern, ...handles] of rules) {
    ok(
      pattern &&
        (pattern === "*" || /^\/[\w./-]+$/.test(pattern)) &&
        handles.every((h) => /^@[\w-]+(?:\/[\w-]+)?$/.test(h)),
    );
    for (const path of paths)
      if (
        pattern === "*" ||
        pattern === `/${path}` ||
        `/${path}`.startsWith(pattern.endsWith("/") ? pattern : `${pattern}/`)
      )
        assigned.set(path, handles);
  }
  return paths.map((p) => assigned.get(p) ?? []);
}
export function codeOwners(input: unknown, paths: string[]) {
  const file = object(input);
  ok(
    file.type === "file" &&
      file.encoding === "base64" &&
      typeof file.content === "string" &&
      file.content.length < 100000,
  );
  return assignments(
    new TextDecoder("utf8", { fatal: true }).decode(Buffer.from(file.content, "base64")),
    paths,
  );
}
export function verifyCodeOwner(input: unknown, paths: string[], login: string) {
  ok(codeOwners(input, paths).every((handles) => handles.some((h) => sameName(h, `@${login}`))));
}
