import { connect } from "../connectors/index.ts";
import { object, requireValue as ok } from "../github/rest.ts";
import type { Policy } from "./policy.ts";
export function profiles(input: unknown) {
  ok(Array.isArray(input) && input.length <= 2);
  const seen = new Set();
  return input.map((raw) => {
    const { service, file, prefix, tool, endpoint, required } = object(raw);
    ok(
      (service === "figma" || service === "cloudflare") &&
        !seen.has(service) &&
        typeof required === "boolean",
    );
    seen.add(service);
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
    const { service, tool, endpoint, required, file, prefix } = profile;
    if (
      service === "figma"
        ? !/\bfigma\b/i.test(text)
        : !p.paths.some((path) => path.startsWith(String(prefix)))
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
