import { positiveId } from "./rest.ts";

export type ReactionTarget = number | { issue: number } | { reviewComment: number };

/** Cosmetic feedback is best effort and cannot change the task outcome. */
export async function acknowledge(
  repo: string,
  target: ReactionTarget,
  token: string,
  request: typeof fetch = fetch,
) {
  const [path, id] =
    typeof target === "number"
      ? (["issues/comments", target] as const)
      : "issue" in target
        ? (["issues", target.issue] as const)
        : (["pulls/comments", target.reviewComment] as const);
  const url = `https://api.github.com/repos/${repo}/${path}/${id}/reactions`;
  const send = async (content: "eyes" | "confused" | "+1" | number) => {
    try {
      if (!positiveId(id) || !/^[-\w]+\/(?!\.{1,2}$)[-\w.]+$/.test(repo) || !token) return;
      const remove = typeof content === "number";
      const response = await request(remove ? `${url}/${content}` : url, {
        method: remove ? "DELETE" : "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/vnd.github+json",
        },
        body: remove ? undefined : JSON.stringify({ content }),
      });
      if (content === "eyes" && response.status === 201) {
        const result = await response.json();
        if (result.content === "eyes" && positiveId(result.id)) return result.id as number;
      } else await response.body?.cancel();
    } catch {
      /* No retry for cosmetic updates. */
    }
  };
  const eyes = await send("eyes");
  return async (success?: boolean) => {
    if (eyes) await send(eyes);
    if (typeof target === "number" && success !== undefined)
      await send(success ? "+1" : "confused");
  };
}
