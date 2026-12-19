import { requireValue as ok } from "../github/rest.ts";

// Only operator-owned configuration enters this resolver. Never use webhook fields.
export function hosting(source: NodeJS.ProcessEnv) {
  ok(!source.HEXYBOT_HOSTING || source.HEXYBOT_HOSTING === "self-hosted");
  return (installation: number, repo: NodeJS.ProcessEnv) => {
    for (const key of ["CMD_API_KEY", "OPENAI_API_KEY", "HEXYBOT_PI_API_KEY"]) {
      const value =
        repo[key] ??
        source[`HEXYBOT_INSTALLATION_${installation}__${key}`] ??
        source[`HEXYBOT_BACKEND_${installation}__${key}`];
      if (value === undefined) continue;
      ok(value.trim());
      repo[key] = value;
    }
  };
}
