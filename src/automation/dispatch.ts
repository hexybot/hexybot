import { createHmac, timingSafeEqual } from "node:crypto";
import { digest } from "../core.ts";
import { object, requireValue as ok, positiveId, Rest, sameName } from "../github/rest.ts";
import type { Queue } from "./queue.ts";

export function incoming(value: unknown, maximum = 32) {
  ok(Array.isArray(value) && value.length <= maximum);
  return value.map((raw) => {
    const { installation, repoId, root, issue, bot, content } = object(raw);
    ok(
      Object.keys(raw).every((k) =>
        ["installation", "repoId", "root", "issue", "bot", "content"].includes(k),
      ) &&
        positiveId(installation) &&
        positiveId(repoId) &&
        positiveId(root) &&
        ((positiveId(issue) && content === undefined) ||
          (issue === undefined &&
            positiveId(bot) &&
            typeof content === "string" &&
            /^[a-f0-9]{64}$/.test(content))) &&
        (bot === undefined || positiveId(bot)),
    );
    return { installation, repoId, root, issue, bot, content };
  });
}
export function issueVersion(issue: Record<string, unknown>) {
  return digest([issue.id, issue.title, issue.body, object(issue.user).id]);
}
function sign(env: NodeJS.ProcessEnv, from: string, to: string, body: string) {
  const key = env[`HEXYBOT_DISPATCH_${from}_${to}`];
  ok(key && key.length >= 32);
  return createHmac("sha256", key).update(body).digest("hex");
}

export async function dispatch(
  q: Queue,
  root: number,
  installation: number,
  repoId: number,
  issue: number,
  version: string,
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
  current: () => boolean,
  probe = false,
) {
  const p = q.p;
  const target = `${installation}_${repoId}`;
  const url = new URL(env[`HEXYBOT_PEER_${target}`] ?? "");
  ok(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/dispatch",
  );
  const token = env[`HEXYBOT_READ_${p.repoId}`];
  ok(token);
  const api = new Rest(token, request);
  const source = object((await api.json(`/repos/${p.repo}`)).data);
  ok(source.id === p.repoId && sameName(source.full_name, p.repo));
  const parent = object((await api.json(`/repos/${p.repo}/issues/${root}`)).data);
  ok(parent.number === root && !parent.pull_request && parent.state === "open");
  const body = JSON.stringify({
    installation: p.installation,
    repoId: p.repoId,
    target,
    root,
    issue,
    version,
    probe,
    time: Date.now(),
  });
  const signature = sign(env, `${p.installation}_${p.repoId}`, target, body);
  ok(current() && !q.stopped());
  if (!probe) q.writeAttempt();
  const response = await request(url, {
    method: "POST",
    body,
    headers: { "Content-Type": "application/json", "X-HexyBot-Signature": signature },
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  await response.body?.cancel();
  ok(response.status === 202);
}

export async function acceptDispatch(
  q: Queue,
  body: string,
  signature: string,
  env: NodeJS.ProcessEnv,
  token: () => Promise<string>,
  request: typeof fetch = fetch,
  current: () => boolean = () => true,
) {
  const p = q.p;
  ok(
    !q.stopped() &&
      current() &&
      p.githubIssues !== false &&
      body.length <= 2048 &&
      /^[a-f0-9]{64}$/.test(signature),
  );
  const { installation, repoId, target, root, issue, version, time, probe } = object(
    JSON.parse(body),
  );
  const rules = p.acceptDispatch?.filter(
    (r) =>
      r.installation === installation &&
      r.repoId === repoId &&
      r.root === root &&
      (r.issue === issue || r.content !== undefined),
  );
  ok(
    typeof probe === "boolean" &&
      rules?.length &&
      positiveId(issue) &&
      target === `${p.installation}_${p.repoId}` &&
      positiveId(time) &&
      Math.abs(Date.now() - time) <= 60000,
  );
  const expected = sign(env, `${installation}_${repoId}`, target, body);
  ok(timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex")));
  const api = new Rest(await token(), request);
  const repo = object((await api.json(`/repos/${p.repo}`)).data);
  ok(repo.id === p.repoId && sameName(repo.full_name, p.repo));
  const ticket = object((await api.json(`/repos/${p.repo}/issues/${issue}`)).data);
  const user = object(ticket.user);
  ok(
    ticket.number === issue &&
      ticket.state === "open" &&
      !ticket.pull_request &&
      positiveId(user.id) &&
      rules.some((rule) =>
        rule.content !== undefined
          ? user.type === "Bot" &&
            rule.bot === user.id &&
            digest([ticket.title, ticket.body]) === rule.content
          : user.type === "User" || (user.type === "Bot" && rule.bot === user.id),
      ) &&
      issueVersion(ticket) === version &&
      current(),
  );
  if (probe) return;
  const input = { number: issue, version };
  return q.enqueue("triage", input, digest(input), user.id);
}
