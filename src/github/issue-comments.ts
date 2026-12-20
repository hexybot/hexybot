import { object, requireValue as ok, positiveId, type Rest } from "./rest.ts";

// An issue can have a triage and a draft note. A PR can have a review note.
// Keep the existing 100-comment budget for everything else, including copies
// of a progress marker. Never follow a response-supplied URL with credentials.
export async function issueComments(
  api: Rest,
  target: string,
  appId?: number,
  signal?: AbortSignal,
) {
  const path = target + "/comments?per_page=100";
  const first = await api.json(path, undefined, signal);
  ok(Array.isArray(first.data) && first.data.length <= 100);
  const comments = first.data.map(object);
  if (!first.next) return comments;
  ok(comments.length === 100 && positiveId(appId));
  const second = await api.json(path + "&page=2", undefined, signal);
  ok(
    !second.next &&
      Array.isArray(second.data) &&
      second.data.length >= 1 &&
      second.data.length <= 2,
  );
  comments.push(...second.data.map(object));
  const ids = comments.map((c) => c.id);
  ok(ids.every(positiveId) && new Set(ids).size === comments.length);
  const progress = new Set<string>();
  for (const c of comments) {
    const kind =
      typeof c.body === "string" &&
      /^<!-- hexybot-progress:(triage|draft|review):[1-9]\d*:[1-9]\d*:(?:active|closed) -->\r?\n/.exec(
        c.body,
      )?.[1];
    if (
      kind &&
      c.performed_via_github_app &&
      object(c.performed_via_github_app).id === appId &&
      object(c.user).type === "Bot"
    )
      progress.add(kind);
  }
  ok(comments.length - progress.size <= 100);
  return comments;
}
