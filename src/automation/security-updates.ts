import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import type { Engine } from "../review.ts";

export type SecurityRule = { alert: number; base: string; name: string; from: string; to: string };
export function securityRule(raw: unknown): SecurityRule {
  const { alert, base, name, from, to } = object(raw);
  const stable = /^(?:0|[1-9]\d{0,6})(?:\.(?:0|[1-9]\d{0,6})){2}$/;
  ok(
    Object.keys(object(raw)).length === 5 &&
      positiveId(alert) &&
      typeof base === "string" &&
      /^[a-f0-9]{40}$/.test(base) &&
      typeof name === "string" &&
      /^(?:@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]{0,150}$/.test(name) &&
      typeof from === "string" &&
      typeof to === "string" &&
      stable.test(from) &&
      stable.test(to),
  );
  const previous = from.split(".").map(Number);
  const delta = to
    .split(".")
    .map((v, i) => Number(v) - Number(previous[i]))
    .find((n) => n !== 0);
  ok(delta && delta > 0);
  return { alert, base, name, from, to };
}
export function verifyAlert(rule: SecurityRule, value: unknown) {
  const alert = object(value),
    dependency = object(alert.dependency),
    issue = object(alert.security_vulnerability);
  ok(
    alert.number === rule.alert &&
      alert.state === "open" &&
      dependency.relationship === "direct" &&
      dependency.manifest_path === "package.json" &&
      object(issue.first_patched_version).identifier === rule.to,
  );
  for (const pkg of [object(issue.package), object(dependency.package)])
    ok(pkg.ecosystem === "npm" && pkg.name === rule.name);
}
export function upgrade(rule: SecurityRule, content: string) {
  const manifest = object(JSON.parse(content));
  const sections = ["dependencies", "devDependencies"].filter(
    (k) => manifest[k] && Object.hasOwn(object(manifest[k]), rule.name),
  );
  const section = sections[0];
  ok(section && sections.length === 1 && object(manifest[section])[rule.name] === rule.from);
  const name = JSON.stringify(rule.name);
  ok(content.split(name).length === 2);
  const offset = content.indexOf(name) + name.length;
  const tail = content.slice(offset);
  const prefix = /^\s*:\s*/.exec(tail)?.[0];
  ok(prefix && tail.slice(prefix.length).startsWith(JSON.stringify(rule.from)));
  const next =
    content.slice(0, offset + prefix.length) +
    JSON.stringify(rule.to) +
    tail.slice(prefix.length + rule.from.length + 2);
  object(manifest[section])[rule.name] = rule.to;
  ok(JSON.stringify(JSON.parse(next)) === JSON.stringify(manifest));
  return next;
}
export function securityEngine(rule: SecurityRule): Engine {
  return async (_system, data) => {
    const { files } = object(JSON.parse(data));
    ok(Array.isArray(files) && files.length === 1);
    const { path, before, content } = object(files[0]);
    ok(path === "package.json" && typeof content === "string");
    return JSON.stringify({ edits: [{ path, before, content: upgrade(rule, content) }] });
  };
}
