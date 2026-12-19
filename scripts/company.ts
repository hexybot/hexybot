import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { policy } from "../src/automation/policy.ts";
import { object, positiveId } from "../src/github/rest.ts";

function fields(input: unknown, keys: string[]) {
  const result = object(input);
  if (Object.keys(result).some((key) => !keys.includes(key)))
    throw new Error("Unexpected company configuration field.");
  return result;
}

export function companyConfig(input: unknown) {
  const { organization, installation, owners, repositories } = fields(input, [
    "organization",
    "installation",
    "owners",
    "repositories",
  ]);
  if (
    typeof organization !== "string" ||
    !/^[a-z0-9-]+$/i.test(organization) ||
    !positiveId(installation) ||
    !Array.isArray(owners) ||
    !owners.length ||
    !owners.every(positiveId) ||
    new Set(owners).size !== owners.length ||
    !Array.isArray(repositories) ||
    !repositories.length ||
    repositories.length > 200
  )
    throw new Error("Supply one organization, installation, owner list and 1–200 repositories.");

  const aliases = new Set<string>();
  const ids = new Set<number>();
  const names = new Set<string>();
  const policies = repositories.map((entry: unknown) => {
    const { alias, repo, repoId } = fields(entry, ["alias", "repo", "repoId"]);
    if (
      typeof alias !== "string" ||
      !/^[a-z][a-z0-9]{0,30}$/.test(alias) ||
      typeof repo !== "string" ||
      repo.split("/")[0]?.toLowerCase() !== organization.toLowerCase() ||
      repo.includes("..") ||
      !positiveId(repoId) ||
      aliases.has(alias) ||
      ids.has(repoId) ||
      names.has(repo.toLowerCase())
    )
      throw new Error(
        "Each repository needs a unique alias, full name and ID in the configured organization.",
      );

    const value = {
      repo,
      repoId,
      installation,
      owners,
      enabled: false,
      mode: "triage",
      publicIntake: false,
      maxCalls: 10,
    };
    policy(value);
    aliases.add(alias);
    ids.add(repoId);
    names.add(repo.toLowerCase());
    return { alias, value };
  });
  const routes = policies.map(({ value: { installation, repoId, repo } }) => ({
    installation,
    repoId,
    repo,
  }));
  return { policies, routes };
}

if (import.meta.main) {
  try {
    const [input, destination, ...extra] = process.argv.slice(2);
    if (!input || !destination || extra.length)
      throw new Error("Usage: node scripts/company.ts INPUT.json NEW_DIRECTORY");
    const { policies, routes } = companyConfig(JSON.parse(readFileSync(input, "utf8")));
    const write = (file: string, value: unknown) =>
      writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    mkdirSync(destination, { mode: 0o700 });
    const directory = join(destination, "policies");
    mkdirSync(directory, { mode: 0o700 });
    for (const { alias, value } of policies) write(join(directory, alias + ".json"), value);
    write(join(destination, "worker-routes.json"), routes);
    console.log("Wrote disabled gateway policies and receipt-only routes.");
  } catch (error) {
    console.error(
      error instanceof SyntaxError ? "Invalid company JSON." : (error as Error).message,
    );
    process.exitCode = 1;
  }
}
