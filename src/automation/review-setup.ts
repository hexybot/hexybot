import { object, requireValue as ok, positiveId } from "../github/rest.ts";

export const repoPattern = /^[a-z0-9][a-z0-9-]*\/[a-z0-9_-][a-z0-9._-]*$/i;
type Reader = (path: string) => Promise<unknown>;
type Repo = {
  repo: string;
  repoId: number;
  ownerId: number;
  defaultBranch?: string;
  archived?: boolean;
};
type Check = { label: string; state: "pass" | "unknown" | "fix"; message: string; link: string };
export function repositoryInfo(input: unknown) {
  const info = object(input);
  const repo = info.full_name,
    repoId = info.id,
    ownerId = object(info.owner).id;
  ok(
    typeof repo === "string" && repoPattern.test(repo) && positiveId(repoId) && positiveId(ownerId),
  );
  return {
    repo,
    repoId,
    ownerId,
    private: info.private === true,
    archived: info.archived === true || info.disabled === true,
    defaultBranch: typeof info.default_branch === "string" ? info.default_branch : undefined,
  };
}
export async function orgPage(org: string, page: number, read: Reader) {
  ok(/^[a-z0-9][a-z0-9-]{0,38}$/i.test(org) && positiveId(page));
  const rows = await read(
    `orgs/${org}/repos?type=all&sort=full_name&direction=asc&per_page=10&page=${page}`,
  );
  ok(Array.isArray(rows) && rows.length <= 10);
  const items = rows.flatMap((row) => {
    try {
      const info = repositoryInfo(row);
      return row.permissions?.admin === true &&
        info.repo.toLowerCase().startsWith(`${org.toLowerCase()}/`)
        ? [info]
        : [];
    } catch {
      return [];
    }
  });
  return { items, more: rows.length === 10 };
}

// Absence is meaningful only when the response covers the complete collection.
export async function reviewChecks(repo: Repo, read: Reader, quick = false) {
  ok(repoPattern.test(repo.repo) && positiveId(repo.repoId) && positiveId(repo.ownerId));
  const checks: Check[] = [];
  const add = (label: string, state: Check["state"], message: string, link: string) =>
    checks.push({ label, state, message, link });
  if (repo.archived) {
    add("Repository", "fix", "Archived or disabled. Choose a writable repository.", "");
    return checks;
  }
  async function collection(path: string, key: string) {
    try {
      const data = object(await read(`repos/${repo.repo}/${path}?per_page=100`));
      const rows = data[key];
      ok(Array.isArray(rows) && rows.length <= 100);
      const items = rows.map((r) => object(r));
      return { items, complete: data.total_count === items.length };
    } catch {
      return { items: [], complete: false };
    }
  }
  const flows = await collection("actions/workflows", "workflows");
  const flow =
    flows.items.find(
      (w) =>
        w.path === ".github/workflows/hexybot.yml" || w.path === ".github/workflows/hexybot.yaml",
    ) ?? flows.items.find((w) => w.name === "HexyBot review");
  if (!flow) {
    add(
      "Review workflow",
      flows.complete ? "fix" : "unknown",
      flows.complete
        ? "Install the review workflow on the default branch or check its custom name."
        : "Could not verify the workflow list.",
      "actions",
    );
    if (quick) return checks;
  } else if (flow.state !== "active")
    add(
      "Review workflow",
      "fix",
      "Enable the review workflow after checking its permissions.",
      "actions",
    );
  else add("Review workflow", "pass", "An active review workflow was found.", "actions");
  const local = await collection("actions/variables", "variables");
  const inherited = local.complete
    ? await collection("actions/organization-variables", "variables")
    : undefined;
  const variable = (key: string) =>
    local.items.find((x) => x.name === key) ?? inherited?.items.find((x) => x.name === key);
  const enrollment = variable("HEXYBOT_REPOSITORIES");
  const pair = `${repo.ownerId}/${repo.repoId}`;
  let enrolled = false;
  try {
    const value = enrollment?.value;
    if (typeof value === "string" && value.startsWith("[") && value.endsWith("]")) {
      const list = JSON.parse(value);
      enrolled = Array.isArray(list) && list.includes(pair);
    }
  } catch {
    /* Treat malformed JSON as an enrollment failure. */
  }
  if (!enrollment && !inherited?.complete)
    add(
      "Enrollment",
      "unknown",
      "Check repository and inherited Actions variables.",
      "settings/variables/actions",
    );
  else
    add(
      "Enrollment",
      enrolled ? "pass" : "fix",
      enrolled
        ? `Includes ${pair}.`
        : `Include "${pair}" in the HEXYBOT_REPOSITORIES JSON array. Repository values override organization values.`,
      "settings/variables/actions",
    );
  if (variable("HEXYBOT_REVIEW_MODE")?.value === "off")
    add(
      "Review mode",
      "fix",
      "Reviews are switched off. Check HEXYBOT_REVIEW_MODE before enabling.",
      "settings/variables/actions",
    );
  if (quick) return checks;
  if (flow?.state === "active") {
    try {
      const path = flow.path;
      ok(typeof path === "string" && /^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(path));
      ok(repo.defaultBranch);
      const file = object(
        await read(
          `repos/${repo.repo}/contents/${path}?ref=${encodeURIComponent(repo.defaultBranch)}`,
        ),
      );
      ok(
        file.encoding === "base64" &&
          typeof file.content === "string" &&
          file.content.length <= 64_000,
      );
      const { parse } = await import("yaml");
      const jobs = object(object(parse(Buffer.from(file.content, "base64").toString("utf8"))).jobs);
      const stages = ["prepare", "reason", "publish"];
      if (Object.hasOwn(jobs, "triage")) stages.push("triage");
      if (Object.hasOwn(jobs, "progress") || Object.hasOwn(jobs, "finish"))
        stages.push("progress", "finish");
      const references = stages.flatMap((stage) => {
        const steps = object(jobs[stage]).steps;
        ok(Array.isArray(steps) && steps.length <= 100);
        const refs = steps.flatMap((value, index) => {
          const { uses, with: inputs } = object(value);
          const label = `${stage} step ${index + 1}`;
          if (typeof uses !== "string") return [];
          if (uses.toLowerCase().startsWith("hexybot/hexybot@"))
            return [{ label, pin: uses.slice("hexybot/hexybot@".length), action: true }];
          if (!uses.toLowerCase().startsWith("actions/checkout@") || inputs === undefined)
            return [];
          const { repository, ref } = object(inputs);
          if (typeof repository === "string" && repository.includes("${{"))
            throw new Error("Dynamic checkout repository");
          return typeof repository === "string" && repository.toLowerCase() === "hexybot/hexybot"
            ? [{ label, pin: typeof ref === "string" ? ref : "", action: false }]
            : [];
        });
        return refs.filter(({ action }) => action).length === 1
          ? refs
          : [{ label: stage, pin: "", action: true }, ...refs];
      });
      if (references.some(({ pin }) => pin.includes("${{")))
        throw new Error("Dynamic workflow pin");
      const pin = references[0]?.pin;
      const mismatches = references.filter(
        (ref) => !/^[a-f0-9]{40}$/.test(ref.pin) || ref.pin !== pin,
      );
      if (mismatches.length)
        add(
          "Review pin",
          "fix",
          `Use one full HexyBot revision throughout the workflow. Check ${mismatches.map(({ label }) => label).join(", ")}.`,
          "actions",
        );
      else
        add(
          "Review pin",
          "pass",
          `All inspected HexyBot references use ${pin}. Run the installed-workflow pilot to verify it.`,
          "actions",
        );
    } catch {
      add(
        "Review pin",
        "unknown",
        "Could not verify the default-branch workflow contents.",
        "actions",
      );
    }
  }
  const envs = await collection("environments", "environments");
  const settings = "settings/environments";
  for (const stage of ["prepare", "reason", "publish"]) {
    const name = `hexybot-${stage}`;
    const env = envs.items.find((e) => e.name === name);
    if (!env)
      add(
        name,
        envs.complete ? "fix" : "unknown",
        envs.complete
          ? "Create this environment and restrict it to the default branch."
          : "Check environment access and plan support.",
        settings,
      );
    else {
      const policy = env.deployment_branch_policy;
      if (
        !policy ||
        typeof policy !== "object" ||
        !("custom_branch_policies" in policy) ||
        !policy.custom_branch_policies
      )
        add(
          name,
          "fix",
          "Restrict deployments to the default branch only. Exclude tags.",
          settings,
        );
      else {
        const rules = await collection(
          `environments/${name}/deployment-branch-policies`,
          "branch_policies",
        );
        const rule = rules.items[0];
        if (!repo.defaultBranch || !rules.complete)
          add(name, "unknown", "Verify branch restrictions and exclude tags.", settings);
        else if (
          rules.items.length === 1 &&
          rule?.type === "branch" &&
          rule.name === repo.defaultBranch
        )
          add(name, "pass", "Limited to the default branch.", settings);
        else add(name, "fix", "Allow only the default branch and exclude tags.", settings);
      }
    }
    const key = stage === "reason" ? "HEXYBOT_MODEL_KEY" : "HEXYBOT_ORG_READ_TOKEN";
    const secrets = env
      ? await collection(`environments/${name}/secrets`, "secrets")
      : { items: [], complete: envs.complete };
    if (secrets.items.some((s) => s.name === key))
      add(`${stage} credential`, "pass", `${key} is present in ${name}.`, settings);
    else if (!secrets.complete)
      add(`${stage} credential`, "unknown", `Verify ${key} in ${name}.`, settings);
    else if (stage !== "reason")
      add(`${stage} credential`, "fix", `For human PRs, configure ${key} in ${name}.`, settings);
    else {
      const keys = await collection("actions/secrets", "secrets");
      const source = keys.items.some((s) => s.name === key)
        ? "repository"
        : (await collection("actions/organization-secrets", "secrets")).items.some(
              (s) => s.name === key,
            )
          ? "organization"
          : "";
      add(
        "Model credential",
        "fix",
        `${source ? `Found a broader ${source} secret. ` : ""}Set ${key} in hexybot-reason for the standard protected workflow. Check named keys separately.`,
        settings,
      );
    }
  }
  return checks;
}
export function reviewReport(repo: Repo, checks: Check[]) {
  const labels = { pass: "Found", unknown: "Unverified", fix: "Needs attention" };
  return `<section><h2>Actions checks · ${repo.repo}</h2><p>For the standard review workflow on human PRs. Checks use metadata only. Confirm the workflow revision, review grant and credential validity with a test PR.</p>
 <div class="scroll"><table><thead><tr><th>Check</th><th>Status</th><th>Details</th></tr></thead><tbody>${checks.map((c) => `<tr><td><a href="https://github.com/${repo.repo}/${c.link}">${c.label}</a></td><td><span class="tag${c.state === "pass" ? "" : " warn"}">${labels[c.state]}</span></td><td>${c.message}</td></tr>`).join("")}</tbody></table></div>
 <p><small>Unverified checks can reflect limited permissions, incomplete results or GitHub API limits. No model calls were made.</small></p></section>`;
}
