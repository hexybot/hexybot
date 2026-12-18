import { positiveId } from "./rest.ts";

/** Cosmetic feedback is best effort and cannot change the task outcome. */
export async function acknowledge(
  repo: string,
  comment: number,
  token: string,
  request: typeof fetch = fetch,
) {
  const url = `https://api.github.com/repos/${repo}/issues/comments/${comment}/reactions`;
  const send = async (content: "eyes" | "+1" | "confused" | number) => {
    try {
      if (!positiveId(comment) || !/^[-\w]+\/[-\w.]+$/.test(repo) || !token) return;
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
      if (!remove && response.ok && content === "eyes") {
        const result = await response.json();
        if (result.content === "eyes" && positiveId(result.id)) return result.id as number;
      } else await response.body?.cancel();
    } catch {
      /* No retry for cosmetic updates. */
    }
  };
  const eyes = await send("eyes");
  return async (ok: boolean) => {
    if (eyes) await send(eyes);
    await send(ok ? "+1" : "confused");
  };
}
