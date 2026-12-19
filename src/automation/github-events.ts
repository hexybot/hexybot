import { object, requireValue as ok, positiveId, sameName } from "../github/rest.ts";
import type { Queue } from "./queue.ts";

// The subscription list is also used by the read-only installation check.
// GitHub delivers installation and installation_repositories automatically.
export const subscriptions = {
  issues: "issues",
  issue_comment: "issues",
  issue_dependencies: "issues",
  issue_relates_to: "issues",
  sub_issues: "issues",
  pull_request: "pull_requests",
  pull_request_review: "pull_requests",
  pull_request_review_thread: "pull_requests",
  pull_request_review_comment: "pull_requests",
  check_run: "checks",
  check_suite: "checks",
  push: "contents",
  status: "statuses",
  workflow_job: "actions",
  workflow_run: "actions",
  repository: "metadata",
  dependabot_alert: "vulnerability_alerts",
  code_scanning_alert: "security_events",
  installation_target: null,
  meta: null,
} as const;

const actions = new Map<string, readonly string[]>([
  ["issue_comment", ["created", "edited"]],
  [
    "pull_request",
    [
      "assigned",
      "auto_merge_disabled",
      "auto_merge_enabled",
      "closed",
      "converted_to_draft",
      "demilestoned",
      "dequeued",
      "edited",
      "enqueued",
      "labeled",
      "locked",
      "milestoned",
      "opened",
      "ready_for_review",
      "reopened",
      "review_request_removed",
      "review_requested",
      "stacked",
      "synchronize",
      "unassigned",
      "unlabeled",
      "unlocked",
    ],
  ],
  ["pull_request_review", ["submitted", "edited", "dismissed"]],
  ["pull_request_review_comment", ["created", "edited", "deleted"]],
  ["pull_request_review_thread", ["resolved", "unresolved"]],
  ["check_run", ["created", "completed", "rerequested", "requested_action"]],
  ["check_suite", ["requested", "rerequested", "completed"]],
  ["installation_repositories", ["added", "removed"]],
  [
    "issues",
    [
      "opened",
      "closed",
      "edited",
      "transferred",
      "deleted",
      "reopened",
      "pinned",
      "unpinned",
      "assigned",
      "unassigned",
      "labeled",
      "unlabeled",
      "milestoned",
      "demilestoned",
      "locked",
      "unlocked",
      "typed",
      "untyped",
      "field_added",
      "field_removed",
    ],
  ],
  [
    "issue_dependencies",
    ["blocked_by_added", "blocked_by_removed", "blocking_added", "blocking_removed"],
  ],
  ["issue_relates_to", ["relates_to_added", "relates_to_removed"]],
  [
    "sub_issues",
    ["parent_issue_added", "parent_issue_removed", "sub_issue_added", "sub_issue_removed"],
  ],
  ["workflow_job", ["queued", "waiting", "in_progress", "completed"]],
  ["workflow_run", ["requested", "in_progress", "completed"]],
  [
    "code_scanning_alert",
    [
      "appeared_in_branch",
      "closed_by_user",
      "created",
      "fixed",
      "reopened",
      "reopened_by_user",
      "updated_assignment",
    ],
  ],
  [
    "dependabot_alert",
    [
      "assignees_changed",
      "auto_dismissed",
      "auto_reopened",
      "created",
      "dismissed",
      "fixed",
      "reintroduced",
      "reopened",
      "withdrawn",
    ],
  ],
  [
    "repository",
    [
      "archived",
      "created",
      "deleted",
      "edited",
      "privatized",
      "publicized",
      "renamed",
      "transferred",
      "unarchived",
    ],
  ],
  ["installation_target", ["renamed"]],
  ["meta", ["deleted"]],
  ["installation", ["created", "deleted", "suspend", "unsuspend", "new_permissions_accepted"]],
]);

// Only call after verifying the exact request body. Unsupported deliveries may
// have neither an installation nor a repository. Never infer scope from a header.
export function routeEvent(event: string, data: Record<string, unknown>) {
  if (
    !Object.hasOwn(subscriptions, event) &&
    event !== "installation" &&
    event !== "installation_repositories"
  )
    return;
  const allowed = actions.get(event);
  if (data.action !== undefined) {
    if (typeof data.action !== "string" || !allowed?.includes(data.action)) return;
  } else {
    ok(!allowed || event === "pull_request" || event === "installation_repositories");
  }
  if (event === "meta") {
    // A hook deletion may be App-wide. It cannot identify an authorized queue.
    const hook = object(data.hook);
    if (
      positiveId(data.hook_id) &&
      hook.id === data.hook_id &&
      (hook.type === "App" || hook.type === "Integration")
    )
      console.warn("GitHub App webhook deleted. Check the App registration and delivery settings.");
    return;
  }
  if (data.installation == null) return;
  // Event names are not signed. A repository delivery must never be
  // reinterpreted as a suspension across an entire installation.
  if (event === "installation_target" && !positiveId(object(data.account).id)) return;

  const installation = object(data.installation).id;
  ok(positiveId(installation));
  if (
    event === "installation" ||
    event === "installation_repositories" ||
    event === "installation_target"
  ) {
    if (data.repository != null) return;
    return { event, data, installation, kind: "installation" as const };
  }
  // Other webhook families also use "deleted" and "edited". Do not allow
  // their payloads to pause a repo if the unsigned event header is changed.
  if (
    event === "repository" &&
    Object.keys(data).some(
      (key) =>
        ![
          "action",
          "changes",
          "enterprise",
          "installation",
          "organization",
          "repository",
          "sender",
        ].includes(key),
    )
  )
    return;
  const repoId = object(data.repository).id;
  ok(positiveId(repoId));
  const notice =
    event === "repository" || event === "dependabot_alert" || event === "code_scanning_alert";
  return {
    event,
    data,
    installation,
    repoId,
    kind: notice ? ("notice" as const) : ("work" as const),
  };
}
export type Delivery = NonNullable<ReturnType<typeof routeEvent>>;

export function lifecycle(q: Queue, { event, data }: Delivery) {
  if (event === "installation_repositories") {
    if (
      data.action === "added" ||
      !Array.isArray(data.repositories_removed) ||
      !data.repositories_removed.some((r) => r?.id === q.p.repoId)
    )
      return;
    q.notice(event, "removed", { pause: true });
    return;
  }
  const action = data.action;
  ok(typeof action === "string");
  let pause =
    event === "installation_target" ||
    (event === "installation" && ["deleted", "suspend"].includes(action));
  if (event === "repository") {
    const repo = object(data.repository);
    ok(repo.id === q.p.repoId);
    pause = ["archived", "deleted", "privatized", "publicized", "renamed", "transferred"].includes(
      action,
    );
    if (!pause) ok(sameName(repo.full_name, q.p.repo));
  } else if (event === "dependabot_alert" || event === "code_scanning_alert") {
    const repo = object(data.repository);
    const { number, updated_at } = object(data.alert);
    ok(repo.id === q.p.repoId && sameName(repo.full_name, q.p.repo) && positiveId(number));
    const occurred = typeof updated_at === "string" ? Date.parse(updated_at) : NaN;
    q.notice(event, action, {
      subject: number,
      occurred: Number.isFinite(occurred) ? occurred : undefined,
    });
    return;
  }
  q.notice(event, action, { pause });
}
