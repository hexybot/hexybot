import { object, requireValue as ok, sameName } from "./rest.ts";

function owns(source: string, paths: string[], login: string) {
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
        handles.length &&
        handles.every((h) => /^@[\w-]+$/.test(h)),
    );
    for (const path of paths)
      if (
        pattern === "*" ||
        pattern === `/${path}` ||
        (pattern.endsWith("/") && `/${path}`.startsWith(pattern))
      )
        assigned.set(path, handles);
  }
  return paths.every((p) => assigned.get(p)?.some((h) => sameName(h, `@${login}`)));
}
export function verifyCodeOwner(input: unknown, paths: string[], login: string) {
  const file = object(input);
  ok(
    file.type === "file" &&
      file.encoding === "base64" &&
      typeof file.content === "string" &&
      file.content.length < 100000,
  );
  ok(
    owns(
      new TextDecoder("utf8", { fatal: true }).decode(Buffer.from(file.content, "base64")),
      paths,
      login,
    ),
  );
}
