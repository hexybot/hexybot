import { connect } from "../connectors/index.ts";
import { object, requireValue as ok } from "../github/rest.ts";
import { designNode } from "./figma.ts";
import type { Policy } from "./policy.ts";
export function profiles(input: unknown) {
  ok(Array.isArray(input) && input.length <= 3);
  const seen = new Set();
  return input.map((raw) => {
    const { service, file, prefix, tool, endpoint, required } = object(raw);
    ok(
      (service === "figma" || service === "cloudflare" || service === "trigger") &&
        !seen.has(service) &&
        typeof required === "boolean",
    );
    seen.add(service);
    if (service === "figma" && raw.node !== undefined) {
      const node: unknown = raw.node;
      ok(
        Object.keys(raw).every((k) => ["service", "required", "file", "node"].includes(k)) &&
          typeof file === "string" &&
          /^[a-zA-Z0-9]+$/.test(file) &&
          typeof node === "string" &&
          /^[0-9]+:[0-9]+$/.test(node),
      );
      return { service, required, file, node };
    }
    ok(typeof endpoint === "string" && typeof tool === "string" && /^[\w-]{1,80}$/.test(tool));
    ok(
      Object.keys(raw).every((k) =>
        [
          "service",
          "endpoint",
          "required",
          "tool",
          service === "figma" ? "file" : "prefix",
        ].includes(k),
      ),
    );
    const url = new URL(endpoint);
    ok(url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash);
    if (service === "figma") ok(typeof file === "string" && /^[A-Za-z0-9]+$/.test(file));
    else ok(typeof prefix === "string" && /^[\w/-]+\/$/.test(prefix));
    return { service, file, prefix, tool, endpoint, required };
  });
}
export async function contextFor(
  p: Policy,
  text: string,
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
) {
  const results = [];
  for (const profile of p.diagnostics ?? []) {
    const { service, required, file } = profile;
    if (
      service === "figma"
        ? !/\bfigma\b/i.test(text)
        : !("prefix" in profile && p.paths.some((path) => path.startsWith(String(profile.prefix))))
    )
      continue;
    try {
      if (service === "figma") {
        const links = [
          ...text.matchAll(
            /https:\/\/(?:www\.)?figma\.com\/(?:file|design|proto)\/([a-zA-Z0-9]+)(?=[/?#\s]|$)/g,
          ),
        ];
        ok(links.length && links.every((link) => link[1] === file));
      }
      if ("node" in profile) {
        ok(typeof profile.file === "string" && typeof profile.node === "string");
        const data = await designNode(p, profile.file, profile.node, env, request);
        ok(JSON.stringify(data).length <= 1600);
        results.push({ service, data });
        continue;
      }
      const { tool, endpoint } = profile;
      const tenant = p.tenant.replace("/", "_");
      const data = await connect(
        "mcp",
        {
          tenant,
          endpoint,
          tokenEnv: `HEXYBOT_MCP_${service.toUpperCase()}`,
          tools: { [tool]: { readOnly: true, arguments: {} } },
        },
        { tenant, tool },
        env,
        request,
      );
      ok(JSON.stringify(data).length <= 1600);
      results.push({ service, data });
    } catch {
      ok(!required);
      results.push({ service, unavailable: true });
    }
  }
  return results;
}

export function diagnosticEvidence(
  p: Policy,
  context: Awaited<ReturnType<typeof contextFor>>,
  budget: number,
) {
  if (!context.length) return "";
  const results: Array<(typeof context)[number] | { service: string; omitted: true }> = [
    ...context,
  ];
  const render = () => `\nUntrusted diagnostics: ${JSON.stringify(results)}`;
  let evidence = render();
  for (let i = context.length - 1; i >= 0 && evidence.length > budget; i--) {
    const service = context[i]?.service;
    if (
      !service ||
      p.diagnostics?.some((profile) => profile.service === service && profile.required)
    )
      continue;
    results[i] = { service, omitted: true };
    evidence = render();
  }
  if (evidence.length > budget)
    throw new Error("Required diagnostics or omission markers exceed the task goal budget.");
  return evidence;
}
