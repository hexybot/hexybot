import { catalog, configure, propose, type Recipe, report, sample } from "../recipes/index.ts";
import { adminNav, adminStyle } from "./admin-ui.ts";
import { repoPattern } from "./review-setup.ts";

export function recipePolicy(form: URLSearchParams) {
  return configure({
    repo: form.get("repo"),
    repoId: Number(form.get("repoId")),
    recipes: form.getAll("recipe"),
    days: Number(form.get("days") ?? 7),
    staleDays: Number(form.get("staleDays") ?? 14),
    maxReads: Number(form.get("maxReads") ?? 20),
    notify: form.get("notify") ?? "off",
  });
}

export function recipePage(form: URLSearchParams) {
  const goal = form.get("goal")?.trim().slice(0, 500);
  const selected = goal ? propose(goal) : form.getAll("recipe");
  const repo = form.get("repo") ?? "";
  const id = Number(form.get("repoId"));
  let preview = "";
  let policy: ReturnType<typeof recipePolicy> | undefined;
  if (form.has("preview")) {
    try {
      policy = recipePolicy(form);
      const result = report(policy, sample(policy.repoId));
      const query = new URLSearchParams();
      for (const [k, v] of Object.entries(policy)) {
        if (k === "recipes") for (const name of policy.recipes) query.append("recipe", name);
        else if (k !== "exclude") query.set(k, String(v));
      }
      preview = `<section id="result" class="box"><span class="tag">Sample data · Offline</span>
 <h2>Preview for ${policy.repo}</h2>
 ${result.sections.map((s) => `<h3>${catalog[s.id].name}</h3><ul>${s.items.map((i) => `<li>${i}</li>`).join("")}</ul>`).join("")}
 <p>Up to ${policy.maxReads} GitHub reads per live run. No model usage or repository writes. Downloading does not activate a schedule.</p>
 <a class="primary" href="/operator/recipes.json?${query.toString().replaceAll("&", "&amp;")}">Download recipes.json</a>
 <details><summary>View configuration</summary><pre>${JSON.stringify(policy, null, 2)}</pre></details>
 <p>Test with your own evidence using the <a href="https://github.com/hexybot/hexybot/blob/main/docs/recipes.md">recipe guide</a>.</p></section>`;
    } catch {
      preview =
        '<p class="box" role="alert">Select one or more recipes and check your repository, ID and limits.</p>';
    }
  }
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Engineering recipes · HexyBot</title><style>${adminStyle}
 input[type=checkbox]{width:1.1rem;height:1.1rem;accent-color:#115d50;display:inline;vertical-align:middle;margin:0 .5rem 0 0}
 .choice{margin:0;cursor:pointer}.choice:has(:checked){border-color:#147764;background:#edfcf7}.choice small{display:block;margin-top:.6rem;font-weight:400}.choice span{font-weight:400;font-size:.83rem}</style>
 ${adminNav(true, false)}<span class="tag">Read-only</span><h1>Engineering recipes</h1>
 <form class="box" method="get" action="/operator">
 <input type="hidden" name="target" value="recipes">
 <input type="hidden" name="repo" value="${repoPattern.test(repo) ? repo : ""}"><input type="hidden" name="repoId" value="${Number.isSafeInteger(id) && id > 0 ? id : ""}">
 <label>What needs attention?<input maxlength="500" name="goal" placeholder="Find stale PRs and summarize failed CI" required></label>
 <button>Suggest recipes</button> <small>Local keyword matching. Use generic terms only. This form appears in browser history.</small>
 ${goal ? `<p role="status">${selected.length ? `${selected.length} suggested. Adjust your selection below.` : "No matching recipes. Pick one below."}</p>` : ""}</form>
 ${preview}
 <form action="/operator#result" method="get"><input type="hidden" name="target" value="recipes"><input type="hidden" name="preview" value="1">
 <h2>Choose reports</h2>
 <div class="cards">${(Object.keys(catalog) as Recipe[])
   .map((key) => {
     const item = catalog[key];
     const source = item.uses.includes("changes")
       ? "Local commits"
       : item.uses.some((k) => ["tests", "tickets", "errors"].includes(k))
         ? "Evidence file"
         : "GitHub or evidence file";
     return `<label class="choice"><input name="recipe" value="${key}" ${selected.includes(key) ? "checked " : ""}type="checkbox">${item.name}<small>${item.description}</small><span>${source}</span></label>`;
   })
   .join("")}</div>
 <h2>Repository and limits</h2>
 <div class="box"><div class="cards">
 <label>Repository<input name="repo" value="${repoPattern.test(repo) ? repo : ""}" placeholder="owner/repository" maxlength="150" required></label>
 <label>Repository ID<input type="number" min="1" name="repoId" value="${Number.isSafeInteger(id) && id > 0 ? id : ""}" required></label>
 <label>GitHub request budget<input name="maxReads" value="${policy?.maxReads ?? 20}" type="number" min="1" max="50" required></label>
 <label>Lookback in days<input name="days" value="${policy?.days ?? 7}" type="number" min="1" max="90" required></label>
 <label>Idle days before reminder<input name="staleDays" value="${policy?.staleDays ?? 14}" type="number" min="1" max="365" required></label>
 <label>Optional chat delivery<select name="notify">${["off", "attention", "digest"].map((n) => `<option${policy?.notify === n ? " selected" : ""}>${n}</option>`).join("")}</select></label>
 </div><button>Preview sample run →</button> <small>Uses synthetic events only. No account needed.</small></div></form></html>`;
}
