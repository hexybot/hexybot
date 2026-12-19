import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import { lookupKeys, planKnowledge, repositorySettings } from "../knowledge/policy.ts";

// Only operator-owned configuration enters this resolver. Never use webhook fields.
export function hosting(source: NodeJS.ProcessEnv) {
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
    const config = object(JSON.parse(catalog));
    const ownerId = config.ownerId;
    ok(positiveId(ownerId));
    // Filter at startup as well as at point of use. The gateway checks live
    // ownership and visibility before a request and before publication.
    const scope = { ownerId, repoId, private: true };
    const select = (override?: unknown) =>
      (["work", "question"] as const).map((task) =>
        planKnowledge(config, scope, task, undefined, override),
      );
    let plans: ReturnType<typeof select>;
    try {
      plans = select(repositorySettings(repo));
    } catch (error) {
      if (!repo.HEXYBOT_REPOSITORY_KNOWLEDGE) throw error;
      // Never silently apply the installation defaults after a rejected opt-out.
      console.warn("Knowledge disabled for repository " + repoId + " due to invalid selection.");
      return;
    }
    const entries = plans.flatMap((plan) => plan.entries);
    if (!entries.length) return;
    repo.HEXYBOT_KNOWLEDGE = catalog;
    const keys = new Set(plans.flatMap(lookupKeys));
    for (const key of keys) {
      if (
        key !== "HEXYBOT_MCP_CONNECTIONS" &&
        key !== "HEXYBOT_REPOSITORY_MCP_CONNECTIONS" &&
        source[prefix + key]
      )
        repo[key] ??= source[prefix + key];
    }
    if (!keys.has("HEXYBOT_MCP_CONNECTIONS")) return;
    const grants = source[prefix + "HEXYBOT_MCP_CONNECTIONS"];
    if (grants) {
      const allowed = Object.entries(object(JSON.parse(grants))).filter(([id, value]) => {
        const grant = object(value);
        return (
          entries.some((e) => e.id === id && e.kind === grant.kind) &&
          grant.ownerId === ownerId &&
          Array.isArray(grant.repoIds) &&
          grant.repoIds.includes(repoId)
        );
      });
      if (allowed.length)
        repo.HEXYBOT_MCP_CONNECTIONS = JSON.stringify(Object.fromEntries(allowed));
    }
  };
}
