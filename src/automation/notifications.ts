import { createHmac } from "node:crypto";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import { checkTransientStatus, TransientRequestError } from "../transient.ts";
import type { Job, Queue } from "./queue.ts";

const descriptions = {
  waiting: "Waiting for an owner to answer or decide on GitHub",
  done: "Task stage complete. Check GitHub for the result",
  draft: "Draft ready for review. Maintainers should check the diff and required CI before merging",
  rejected: "Proposal closed. No draft will start from it",
  failed: "Task stopped. The operator should check the run before retrying",
  blocked: "Work blocked. The owner should check the linked prerequisites",
  pending: "Waiting on linked work",
  merged: "All PRs in the linked plan merged",
  completed: "Linked issue plan complete",
  checks_failed: "Checks failed. The PR author should inspect the failed job",
  checks_passed: "Configured checks passed. Maintainers should check outstanding reviews",
  step_merged: "Linked step merged",
  changes_requested: "Changes requested. The PR author should respond to the review",
  started: "Work started",
  cancelled: "Task cancelled",
};
export function statusText(status: string) {
  ok(Object.hasOwn(descriptions, status));
  return descriptions[status as keyof typeof descriptions];
}
const events = Object.keys(descriptions);
export function destinations(input: unknown, maximum = 8) {
  ok(Array.isArray(input) && input.length <= maximum);
  const seen = new Set();
  return input.map((raw) => {
    const { id, type, events: filter, issue, ticket } = object(raw);
    ok(Object.keys(raw).every((k) => ["id", "type", "events", "issue", "ticket"].includes(k)));
    ok(typeof id === "string" && /^[A-Z][A-Z0-9_]{0,31}$/.test(id) && !seen.has(id));
    seen.add(id);
    ok(type === "slack" || type === "mattermost" || type === "webhook" || type === "itsaplan");
    ok(
      Array.isArray(filter) &&
        filter.length &&
        filter.length <= events.length &&
        filter.every((e) => events.includes(e)),
    );
    if (type === "itsaplan")
      ok(positiveId(issue) && typeof ticket === "string" && /^[\w-]{1,100}$/.test(ticket));
    else ok((issue === undefined || positiveId(issue)) && ticket === undefined);
    return { id, type, events: filter as string[], issue, ticket };
  });
}
export async function deliver(q: Queue, job: Job, env: NodeJS.ProcessEnv, request: typeof fetch) {
  const { task, status, destination, issue, sequence, step, sha, repoId } = job.payload;
  const route = q.p.notifications?.find((r) => r.id === destination);
  ok(
    route &&
      typeof status === "string" &&
      route.events.includes(status) &&
      typeof task === "string" &&
      /^[a-f0-9]{32}$/.test(task) &&
      positiveId(issue),
  );
  const url = new URL(env[`HEXYBOT_NOTIFY_${route.id}`] ?? "");
  ok(url.protocol === "https:" && !url.username && !url.password && !url.hash);
  const headers = new Headers({ "Content-Type": "application/json", "Idempotency-Key": job.id });
  const text = `${statusText(status)} · HexyBot #${issue} · task ${task}${step ? ` · ${step}` : ""}`;
  let body = JSON.stringify({ text });
  if (route.type === "slack") ok(url.origin === "https://hooks.slack.com");
  if (route.type === "itsaplan") {
    const token = env[`HEXYBOT_PLAN_${route.id}`];
    ok(token && route.issue === issue);
    headers.set("Authorization", `Bearer ${token}`);
    body = JSON.stringify({ ticket: route.ticket, delivery: job.id, text });
  }
  if (route.type === "webhook") {
    const secret = env[`HEXYBOT_SIGN_${route.id}`];
    ok(secret && secret.length >= 32);
    body = JSON.stringify({
      version: 1,
      id: job.id,
      task,
      issue,
      status,
      sequence,
      step,
      sha,
      repoId,
    });
    const time = String(Math.floor(Date.now() / 1000));
    headers.set("X-HexyBot-Timestamp", time);
    headers.set(
      "X-HexyBot-Signature",
      `sha256=${createHmac("sha256", secret).update(`${time}.${body}`).digest("hex")}`,
    );
  }
  q.guard(job);
  const response = await request(url, {
    method: "POST",
    body,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  }).catch(() => {
    throw new TransientRequestError("Delivery unavailable");
  });
  await response.body?.cancel();
  checkTransientStatus(response.status);
  ok(response.ok);
}
