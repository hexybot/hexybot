import { requireValue as ok } from "../github/rest.ts";

// Only operator-owned configuration enters this resolver. Never use webhook fields.
export function hosting(source: NodeJS.ProcessEnv, now = Date.now) {
  const mode = source.HEXYBOT_HOSTING ?? "self-hosted";
  ok(mode === "hosted" || mode === "self-hosted");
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
    const until = source[`HEXYBOT_PAID_UNTIL_${installation}`];
    const expiry = until && /^[1-9]\d*$/.test(until) ? Number(until) : 0;
    return () => mode === "self-hosted" || (Number.isSafeInteger(expiry) && now() < expiry);
  };
}
