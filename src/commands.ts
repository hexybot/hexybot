import { readFileSync, statSync } from "node:fs";
import { addPlan, plans, refreshPlans } from "./automation/linked.ts";
import { policy } from "./automation/policy.ts";
import type { Queue } from "./automation/queue.ts";
import { connect } from "./connectors/index.ts";
import { requireValue as ok } from "./github/rest.ts";
import { stagedFiles } from "./local/staged.ts";
import { securityInbox } from "./maintenance/inbox.ts";
import { investigate } from "./maintenance/index.ts";
import { scan } from "./maintenance/scan.ts";
import { lookupGraph, publishGraph } from "./quality/git-graph.ts";
import { analyze, buildRepositoryMap } from "./quality/index.ts";

export function load(file?: string): unknown {
  ok(file && statSync(file).size <= 1_048_576);
  return JSON.parse(readFileSync(file, "utf8"));
}
function admin(q: Queue, op?: string, id?: string) {
  switch (op) {
    case "deliveries":
      return q.deliveries();
    case "add-plan":
      return { issue: addPlan(q, load(id)) };
    case "plans":
      return {
        budget: q.budget(),
        plans: plans(q).map((p) => ({
          issue: p.issue,
          steps: p.steps.length,
          ...q.snapshot(p.issue),
        })),
      };
    case "linked": {
      const roots = plans(q);
      if (id) {
        ok(roots.some((p) => p.issue === Number(id)));
        return q.snapshot(Number(id));
      }
      return Array.isArray(q.p.linked) || roots.length > 1
        ? roots.map((p) => q.snapshot(p.issue))
        : q.snapshot();
    }
    case "health":
      return q.health();
    case "redact":
      return { redacted: q.redact(Number(id)) };
    case "config":
      return q.p;
    case "pending":
      return q.list("waiting").map((item) => ({ ...item, ref: q.sign(String(item.id)) }));
    case "cost":
      return { calls: q.cost(), dailyLimit: q.p.maxCalls };
    case "status":
      return { paused: q.stopped(), tasks: q.list(), notices: q.notices() };
    case "export":
      return { policy: q.p, calls: q.cost(), tasks: q.list().map((row) => q.get(String(row.id))) };
    case "cancel":
      ok(id);
      q.cancel(id);
      break;
    case "restart":
      ok(id);
      q.restart(id);
      break;
    case "retry":
      ok(id);
      q.retry(id);
      break;
    case "resume":
      q.start();
      break;
    case "pause":
      q.stop();
      break;
    case "rollback":
      q.stop();
      for (const row of q.list())
        if (["queued", "waiting", "running", "failed", "held"].includes(String(row.status)))
          q.cancel(String(row.id));
      break;
    case "delete":
      ok(id === q.p.tenant);
      q.purge();
      break;
    default:
      throw new Error("Unknown admin operation.");
  }
  return { operation: op, paused: q.stopped() };
}
export async function command(args: string[], staged: boolean, paged = false) {
  const [name, a, b, c, d] = args;
  if (name === "analyze") {
    ok(staged && args.length <= 2);
    return analyze(stagedFiles(process.cwd()), a ? load(a) : undefined, process.cwd(), paged);
  }
  ok(!staged);
  if (name === "propose-skills") {
    ok(args.length === 4);
    return (await import("./strategies.ts")).proposeSkills(load(c), Number(a), Number(b));
  }
  if (name === "compare-strategies") {
    ok(args.length === 4);
    return (await import("./strategies.ts")).compareStrategies(load(c), Number(a), Number(b));
  }
  if (name === "intelligence") {
    ok(args.length === 2);
    return (await import("./intelligence.ts")).intelligence(process.cwd(), load(a));
  }
  if (name === "evaluate-learning") {
    ok(args.length === 4);
    return (await import("./learning.ts")).evaluateLearning(load(c), Number(a), Number(b));
  }
  if (name === "learn") {
    ok(args.length === 4);
    return (await import("./learning.ts")).learn(load(c), Number(a), Number(b));
  }
  if (name === "graph") {
    ok(args.length === 3);
    return publishGraph(load(a), load(b));
  }
  if (name === "callers") {
    ok(args.length === 5 && c && d);
    const scope = load(a) as Record<string, unknown>;
    if (c.startsWith("@")) {
      try {
        const manifest = load(c.slice(1)) as { tree: string; checksum: string };
        ok(
          typeof manifest.tree === "string" &&
            /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(manifest.tree) &&
            typeof manifest.checksum === "string",
        );
        return lookupGraph({ ...scope, tree: manifest.tree }, () => load(b), manifest.checksum, d);
      } catch {
        return lookupGraph(scope, () => null, "", d);
      }
    }
    return lookupGraph(scope, () => load(b), c, d);
  }
  if (name === "map") {
    const paths = load(b);
    ok(args.length === 3 && Array.isArray(paths) && paths.every((p) => typeof p === "string"));
    return buildRepositoryMap(load(a) as Parameters<typeof buildRepositoryMap>[0], paths);
  }
  if (name === "inspect") {
    ok(a && args.length === 3);
    if (a === "app")
      return (await import("./automation/app-inspection.ts")).inspectApp(
        policy(load(b)),
        process.env,
      );
    if (a === "security-inbox")
      return securityInbox((load(b) as { repo: string }).repo, process.env.GH_TOKEN ?? "");
    if (a === "code-scanning") {
      const input = load(b) as { repo: string; branch: string; sha: string };
      return scan(input.repo, input.branch, input.sha, process.env.GH_TOKEN ?? "");
    }
    return investigate(a, load(b), process.env.GH_TOKEN ?? "");
  }
  if (name === "connect") {
    ok(a && args.length === 4);
    return connect(a, load(b), load(c), process.env);
  }
  const serve = name === "gateway";
  ok(serve ? args.length === 3 : name === "admin" && args.length >= 4 && args.length <= 5);
  const config = serve ? a : b,
    file = serve ? b : c;
  ok(file);
  process.umask(0o077);
  if (serve && config && statSync(config).isDirectory()) {
    const { multiGateway } = await import("./automation/multi-gateway.ts");
    const group = multiGateway(config, file, process.env);
    try {
      return await group.run();
    } finally {
      await group.close();
    }
  }
  const p = policy(load(config));
  const { Queue } = await import("./automation/queue.ts");
  const q = new Queue(file, p, process.env.HEXYBOT_STATE_SECRET ?? "");
  try {
    if (serve) {
      const { gateway } = await import("./automation/gateway.ts");
      return await gateway(q, () => policy(load(config)).revision === p.revision, process.env);
    }
    if (a === "pilot") {
      ok(!d);
      return await (await import("./automation/linked.ts")).pilot(q, process.env);
    }
    if (a === "track" || a === "prerequisite") {
      const { track, prerequisite } = await import("./automation/linked.ts");
      if (a === "track") {
        if (!d && (Array.isArray(q.p.linked) || plans(q).length > 1))
          return await refreshPlans(q, process.env, fetch, () => true, false, false);
        return await track(q, process.env, fetch, d ? Number(d) : undefined);
      }
      ok(d);
      const [id, approval, ...rest] = d.split(":");
      ok(id && !rest.length);
      return await prerequisite(q, id, approval, process.env);
    }
    return admin(q, a, d);
  } finally {
    q.close();
  }
}
