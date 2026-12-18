import { protectedPath, riskyText, unsafeChar } from "../core.ts";
import { secretPath } from "../drafts/tree.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import type { Engine } from "../review.ts";

export function codeFix(input: unknown) {
  const { alert, base, tool, rule, path, line, from, to } = object(input);
  ok(
    Object.keys(object(input)).length === 8 &&
      positiveId(alert) &&
      positiveId(line) &&
      typeof base === "string" &&
      /^[0-9a-f]{40}$/.test(base),
  );
  ok(
    typeof path === "string" &&
      /^[\w-][\w./-]*$/.test(path) &&
      !protectedPath(path) &&
      !secretPath(path),
  );
  ok(
    typeof tool === "string" &&
      typeof rule === "string" &&
      typeof from === "string" &&
      typeof to === "string" &&
      from !== to,
  );
  for (const value of [tool, rule, from, to])
    ok(
      value.trim() &&
        value.length <= 500 &&
        !unsafeChar.test(value) &&
        !/[\r\n]/.test(value) &&
        !riskyText.test(value),
    );
  return { alert, base, tool, rule, path, line, from, to };
}
type Fix = ReturnType<typeof codeFix>;
export function checkScan(fix: Fix, value: unknown, branch: unknown) {
  const a = object(value),
    instance = object(a.most_recent_instance),
    location = object(instance.location);
  ok(
    typeof branch === "string" &&
      branch &&
      a.number === fix.alert &&
      a.state === "open" &&
      object(a.tool).name === fix.tool &&
      object(a.rule).id === fix.rule &&
      instance.state === "open" &&
      instance.commit_sha === fix.base &&
      instance.ref === `refs/heads/${branch}` &&
      location.path === fix.path &&
      location.start_line === fix.line,
  );
}
export function fixLine(fix: Fix, content: string) {
  const lines = content.split("\n");
  const old = lines[fix.line - 1];
  ok(old === fix.from || old === `${fix.from}\r`);
  lines[fix.line - 1] = fix.to + (old.endsWith("\r") ? "\r" : "");
  return lines.join("\n");
}
export function codeEngine(fix: Fix): Engine {
  return async (_system, data) => {
    const { files } = object(JSON.parse(data));
    ok(Array.isArray(files) && files.length === 1);
    const { path, content, before } = object(files[0]);
    ok(path === fix.path && typeof content === "string");
    return JSON.stringify({ edits: [{ path, before, content: fixLine(fix, content) }] });
  };
}
