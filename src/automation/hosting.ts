import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import { lookupKeys, planKnowledge, repositorySettings } from "../knowledge/policy.ts";

// Only operator-owned configuration enters this resolver. Never use webhook fields.
export function hosting(source: NodeJS.ProcessEnv, hosted = false) {
  ok(!source.HEXYBOT_HOSTING || source.HEXYBOT_HOSTING === "self-hosted");
  return (installation: number, repo: NodeJS.ProcessEnv, repoId?: number) => {
    for (const key of ["CMD_API_KEY", "OPENAI_API_KEY", "HEXYBOT_PI_API_KEY"]) {
      const value =
        repo[key] ??
        source[`HEXYBOT_INSTALLATION_${installation}__${key}`] ??
        source[`HEXYBOT_BACKEND_${installation}__${key}`];
      if (value === undefined) continue;
      ok(value.trim());
      repo[key] = value;
    }
    if (!repoId) return;
    const prefix = "HEXYBOT_INSTALLATION_" + installation + "__";
    const catalog = source[prefix + "HEXYBOT_KNOWLEDGE"];
    if (!catalog) return;
    ok(repo.HEXYBOT_KNOWLEDGE === undefined && repo.HEXYBOT_MCP_CONNECTIONS === undefined);
    let ownerId: number;
    let plans: ReturnType<typeof planKnowledge>[];
    try {
      const config = object(JSON.parse(catalog));
      ok(positiveId(config.ownerId));
      ownerId = config.ownerId;
      const scope = { ownerId, repoId, private: true };
      const override = repositorySettings(repo);
      plans = (["work", "question"] as const).map((task) =>
        planKnowledge(config, scope, task, undefined, override),
      );
    } catch (error) {
      if (!hosted && !repo.HEXYBOT_REPOSITORY_KNOWLEDGE) throw error;
      console.warn(
        "Knowledge disabled for repository " + repoId + " due to invalid catalog or selection.",
      );
      return;
    }
    const entries = plans.flatMap((plan) => plan.entries);
    if (!entries.length) return;
    const keys = new Set(plans.flatMap(lookupKeys));
    const grants = source[prefix + "HEXYBOT_MCP_CONNECTIONS"];
    let allowed: [string, unknown][] = [];
    if (keys.has("HEXYBOT_MCP_CONNECTIONS") && grants) {
      try {
        allowed = Object.entries(object(JSON.parse(grants))).filter(([id, value]) => {
          const grant = object(value);
          return (
            entries.some((e) => e.id === id && e.kind === grant.kind) &&
            grant.ownerId === ownerId &&
            Array.isArray(grant.repoIds) &&
            grant.repoIds.includes(repoId)
          );
        });
      } catch (error) {
        if (!hosted) throw error;
        console.warn("Knowledge disabled for repository " + repoId + " due to invalid MCP grants.");
        return;
      }
    }
    repo.HEXYBOT_KNOWLEDGE = catalog;
    for (const key of keys) {
      if (
        key !== "HEXYBOT_MCP_CONNECTIONS" &&
        key !== "HEXYBOT_REPOSITORY_MCP_CONNECTIONS" &&
        source[prefix + key]
      )
        repo[key] ??= source[prefix + key];
    }
    if (allowed.length) repo.HEXYBOT_MCP_CONNECTIONS = JSON.stringify(Object.fromEntries(allowed));
  };
}
