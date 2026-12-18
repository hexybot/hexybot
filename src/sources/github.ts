import { digest } from "../core.ts";
import { object, requireValue as ok, positiveId, Rest } from "../github/rest.ts";
import { type CiRule, stale, type Task } from "./select.ts";

export type Repository = { repo: string; repoId: number };
export function github(c: Repository, token: string, request: typeof fetch) {
  ok(/^[\w-]+\/[\w.-]+$/.test(c.repo) && !c.repo.includes("..") && positiveId(c.repoId));
  const root = `/repos/${c.repo}`;
  const api = new Rest(token, request);
  async function get(path: string) {
    const page = await api.json(root + path);
    if (!page.next) return page.data;
    const field = path.startsWith("/actions/workflows?")
      ? "workflows"
      : path.startsWith("/actions/runs?") || path.includes("/runs?")
        ? "workflow_runs"
        : path.includes("/check-runs?")
          ? "check_runs"
          : path.includes("/jobs?")
            ? "jobs"
            : undefined;
    const rows = (data: unknown) => {
      const items = field ? object(data)[field] : data;
      ok(Array.isArray(items));
      return items;
    };
    const items = [...rows(page.data)];
    const seen = new Set<string>();
    let current = page;
    for (let n = 2; current.next; n++) {
      ok(n <= 10 && path.includes("?"));
      const cursor = current.cursor;
      if (cursor) {
        ok(!seen.has(cursor));
        seen.add(cursor);
      } else ok(!path.includes("secret-scanning/") && !path.includes("dependabot/alerts"));
      current = await api.json(
        root + path + (cursor ? `&after=${encodeURIComponent(cursor)}` : `&page=${n}`),
      );
      items.push(...rows(current.data));
      ok(items.length <= 1000);
    }
    return field ? { ...object(page.data), [field]: items } : items;
  }
  async function identity() {
    const repo = object(await get(""));
    const branch = repo.default_branch;
    ok(
      repo.id === c.repoId &&
        repo.full_name === c.repo &&
        typeof branch === "string" &&
        repo.archived === false,
    );
    const head = object(await get(`/commits/${encodeURIComponent(branch)}`)).sha;
    ok(typeof head === "string" && /^[a-f0-9]{40}$/.test(head));
    return { head, branch, private: repo.private === true };
  }
  async function pulls() {
    const rows = await get("/pulls?state=open&per_page=100");
    ok(Array.isArray(rows));
    return rows.map(object);
  }
  async function ci(hours: number, now: number, rules?: CiRule[]) {
    ok(Number.isInteger(hours) && hours >= 1 && hours <= 720);
    const { branch, head } = await identity();
    const query = new URLSearchParams({
      branch,
      head_sha: head,
      ...(rules ? {} : { event: "push" }),
      per_page: "100",
    });
    const rows = object(await get(`/actions/runs?${query}`)).workflow_runs;
    ok(Array.isArray(rows));
    const failures = stale(
      rows
        .map(object)
        .filter((r) => r.head_branch === branch && object(r.head_repository).id === c.repoId),
      head,
      now,
      hours,
      rules,
    );
    if (!failures.length) return [];
    const open = await pulls();
    if (
      open.some(
        (p) =>
          object(p.base).ref === branch &&
          p.head &&
          object(p.head).sha === head &&
          Date.parse(String(p.updated_at)) > now - 7200000,
      )
    )
      return [];
    return failures.map(
      (r): Task => ({
        source: "ci",
        id: String(r.workflow_id),
        revision: digest([r.id, r.run_attempt, r.updated_at, head]),
        priority: 2,
        action: "repair",
        goal: `Reproduce and fix failed workflow ${r.workflow_id} on this revision. Preserve all checks, tests and security controls.`,
      }),
    );
  }
  async function updates(now: number, owners?: number[], hours = 12) {
    if (owners)
      ok(
        Array.isArray(owners) &&
          owners.length > 0 &&
          owners.every(positiveId) &&
          Number.isInteger(hours) &&
          hours > 0 &&
          hours <= 720,
      );
    const tasks: Task[] = [];
    const { branch } = await identity();
    const open = await pulls();
    for (const p of open) {
      const user = object(p.user),
        head = object(p.head);
      const bot =
        user.id === 49699333 && user.login === "dependabot[bot]"
          ? "dependabot"
          : user.id === 29139614 && user.login === "renovate[bot]"
            ? "renovate"
            : null;
      if (
        (owners
          ? user.type !== "User" || !positiveId(user.id) || !owners.includes(user.id)
          : !bot || user.type !== "Bot") ||
        object(p.base).ref !== branch ||
        !head.repo ||
        object(head.repo).id !== c.repoId ||
        p.draft !== false
      )
        continue;
      const { sha, ref } = head;
      ok(
        positiveId(p.number) &&
          typeof sha === "string" &&
          /^[a-f0-9]{40}$/.test(sha) &&
          typeof ref === "string" &&
          (owners ? ref !== branch : ref.startsWith(`${bot}/`)),
      );
      if (owners && !(Date.parse(String(p.updated_at)) <= now - 7200000)) continue;
      if (open.some((other) => object(other.base).ref === ref)) continue;
      const pr = object(await get(`/pulls/${p.number}`));
      ok(object(pr.head).sha === sha && pr.state === "open");
      const state = pr.mergeable_state;
      const checks = object(await get(`/commits/${sha}/check-runs?per_page=100`)).check_runs;
      ok(Array.isArray(checks));
      if (checks.some((x) => x.status !== "completed")) continue;
      const failed = checks.some((x) => ["failure", "timed_out"].includes(x.conclusion));
      if (owners) {
        const failures = checks.filter(
          (x) => x.conclusion === "failure" || x.conclusion === "timed_out",
        );
        if (
          !failures.length ||
          pr.mergeable !== true ||
          failures.some((x) => !(Date.parse(x.completed_at) <= now - hours * 3600000))
        )
          continue;
        tasks.push({
          source: "pullCi",
          id: String(p.number),
          revision: digest([sha, failures.map((x) => x.id)]),
          priority: 2,
          action: "repair",
          goal: "Reproduce the failing PR check and fix the underlying behavior. Preserve test coverage and security controls.",
          parent: { pr: p.number, sha, branch: ref },
        });
        continue;
      }
      const conflict = pr.mergeable === false;
      if (!failed && !conflict && !(Date.parse(String(p.updated_at)) <= now - 12 * 3600000))
        continue;
      const repair = failed && pr.mergeable === true;
      tasks.push({
        source: "updates",
        id: String(p.number),
        revision: digest([sha, state, failed]),
        priority: 3,
        action: conflict ? "rebase-required" : repair ? "repair" : "review-merge-policy",
        ...(repair
          ? {
              goal: "Repair compatibility with the dependency update on this branch. Keep the upgrade and all tests intact.",
              parent: { pr: p.number, sha, branch: ref },
            }
          : {}),
      });
    }
    return tasks;
  }
  async function alerts(source: "secrets" | "dependencies" | "scanning") {
    const path =
      source === "secrets"
        ? "secret-scanning/alerts?hide_secret=true"
        : source === "dependencies"
          ? "dependabot/alerts?sort=created"
          : "code-scanning/alerts?ref=" +
            encodeURIComponent(`refs/heads/${(await identity()).branch}`);
    const rows = await get(`/${path}&state=open&per_page=100`);
    ok(Array.isArray(rows));
    return rows.map((row): Task => {
      const a = object(row);
      ok(positiveId(a.number) && a.state === "open");
      const base = { source, id: String(a.number) };
      if (source === "secrets") {
        const action = a.validity === "inactive" ? "confirm-revocation" : "rotate-and-investigate";
        return { ...base, revision: digest([a.number, action, a.updated_at]), priority: 0, action };
      }
      const code = source === "scanning";
      const rule = object(code ? a.rule : a.security_advisory);
      const severity = rule.security_severity_level ?? rule.severity;
      const priority = severity === "critical" ? 1 : severity === "high" ? 2 : 4;
      const vuln = code ? null : object(a.security_vulnerability);
      const name = code ? rule.id : object(vuln?.package).name;
      const version = vuln?.first_patched_version
        ? object(vuln.first_patched_version).identifier
        : null;
      const safe = (v: unknown) => typeof v === "string" && /^[@\w./:+-]{1,160}$/.test(v);
      const goal = safe(name)
        ? code
          ? `Fix the code scanning finding for rule ${name}. Preserve analysis and add regression coverage.`
          : safe(version)
            ? `Upgrade vulnerable package ${name} to a compatible patched version starting at ${version}. Keep lockfiles consistent.`
            : undefined
        : undefined;
      return {
        ...base,
        priority,
        revision: digest([a.number, name, version, a.updated_at]),
        action: goal ? "draft" : "investigate",
        goal,
      };
    });
  }
  return { identity, ci, updates, alerts, get };
}
