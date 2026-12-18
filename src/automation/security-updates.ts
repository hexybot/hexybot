import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import type { Engine } from "../review.ts";

export type SecurityRule = {
  alert: number;
  base: string;
  name: string;
  from: string;
  to: string;
  ecosystem?: "pip";
  integrity?: string;
};
export function securityRule(raw: unknown): SecurityRule {
  const { alert, base, name, from, to, ecosystem, integrity } = object(raw);
  const stable = /^(?:0|[1-9]\d{0,6})(?:\.(?:0|[1-9]\d{0,6})){2}$/;
  ok(
    Object.keys(object(raw)).every((k) =>
      ["alert", "base", "name", "from", "to", "ecosystem", "integrity"].includes(k),
    ) &&
      (ecosystem === undefined || ecosystem === "pip") &&
      (integrity === undefined ||
        (ecosystem === undefined &&
          typeof integrity === "string" &&
          /^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/.test(integrity))) &&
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
  if (ecosystem === "pip") ok(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name));
  return {
    alert,
    base,
    name,
    from,
    to,
    ...(ecosystem === "pip" ? { ecosystem } : {}),
    ...(integrity ? { integrity } : {}),
  };
}
export function verifyAlert(rule: SecurityRule, value: unknown) {
  const alert = object(value),
    dependency = object(alert.dependency),
    issue = object(alert.security_vulnerability);
  ok(
    alert.number === rule.alert &&
      alert.state === "open" &&
      dependency.relationship === "direct" &&
      dependency.manifest_path === securityPaths(rule)[0] &&
      object(issue.first_patched_version).identifier === rule.to,
  );
  for (const pkg of [object(issue.package), object(dependency.package)])
    ok(pkg.ecosystem === (rule.ecosystem ?? "npm") && pkg.name === rule.name);
}
export function upgrade(rule: SecurityRule, content: string) {
  if (rule.ecosystem === "pip") {
    let found = false;
    const lines = content.split("\n").map((line) => {
      if (!line.trim() || line.startsWith("#")) return line;
      const match = /^([a-z0-9][a-z0-9_.-]*)==(\d+\.\d+\.\d+)(\r?)$/i.exec(line);
      ok(match?.[1]);
      if (match[1].toLowerCase().replace(/[_.-]+/g, "-") !== rule.name) return line;
      ok(!found && match[2] === rule.from);
      found = true;
      return `${match[1]}==${rule.to}${match[3]}`;
    });
    ok(found);
    return lines.join("\n");
  }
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
export function securityPaths(rule: SecurityRule) {
  return rule.ecosystem
    ? ["requirements.txt"]
    : rule.integrity
      ? ["package.json", "package-lock.json"]
      : ["package.json"];
}
export function replacement(rule: SecurityRule, path: string, content: string) {
  if (path !== "package-lock.json") return upgrade(rule, content);
  const lock = object(JSON.parse(content)),
    packages = object(lock.packages);
  ok(
    rule.integrity &&
      lock.lockfileVersion === 3 &&
      Object.keys(packages).length === 2 &&
      !lock.dependencies,
  );
  const root = object(packages[""]),
    leaf = object(packages[`node_modules/${rule.name}`]);
  const tar = (version: string) =>
    "https://registry.npmjs.org/" +
    rule.name +
    "/-/" +
    rule.name.split("/").at(-1) +
    "-" +
    version +
    ".tgz";
  ok(
    Object.keys(leaf).every((k) => ["version", "resolved", "integrity", "dev"].includes(k)) &&
      leaf.version === rule.from &&
      leaf.resolved === tar(rule.from) &&
      typeof leaf.integrity === "string" &&
      leaf.integrity !== rule.integrity,
  );
  packages[""] = JSON.parse(upgrade(rule, JSON.stringify(root)));
  Object.assign(leaf, { version: rule.to, resolved: tar(rule.to), integrity: rule.integrity });
  return `${JSON.stringify(lock, null, 2)}\n`;
}
export function securityEngine(rule: SecurityRule): Engine {
  return async (_system, data) => {
    const { files } = object(JSON.parse(data));
    const paths = securityPaths(rule);
    ok(Array.isArray(files) && files.length === paths.length);
    return JSON.stringify({
      edits: paths.map((path) => {
        const { before, content } = object(files.find((f) => f.path === path));
        ok(typeof content === "string");
        return { path, before, content: replacement(rule, path, content) };
      }),
    });
  };
}
