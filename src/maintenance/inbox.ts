import { GitHubStatusError, object, requireValue as ok, positiveId, Rest } from "../github/rest.ts";

type Item = {
  number: number;
  priority: "urgent" | "high" | "normal";
  action: "rotate-and-investigate" | "confirm-revocation" | "upgrade" | "investigate";
};
export async function securityInbox(repo: string, token: string, request: typeof fetch = fetch) {
  ok(/^[-\w]+\/[-\w.]+$/.test(repo) && !repo.includes("..") && token);
  const api = new Rest(token, request);
  async function read(secret: boolean) {
    const items: Item[] = [];
    const endpoint = secret
      ? "secret-scanning/alerts?hide_secret=true"
      : "dependabot/alerts?sort=created";
    try {
      let cursor = "";
      const seen = new Set<string>();
      for (let page = 1; page <= 5; page++) {
        const result = await api.json(
          `/repos/${repo}/${endpoint}&state=open&per_page=50${cursor ? `&after=${encodeURIComponent(cursor)}` : ""}`,
        );
        ok(Array.isArray(result.data) && result.data.length <= 50);
        for (const row of result.data) {
          const alert = object(row);
          ok(
            alert.state === "open" &&
              positiveId(alert.number) &&
              !items.some((item) => item.number === alert.number),
          );
          if (secret) {
            const inactive = alert.validity === "inactive";
            items.push({
              number: alert.number,
              priority: inactive ? "high" : "urgent",
              action: inactive ? "confirm-revocation" : "rotate-and-investigate",
            });
          } else {
            const severity = object(alert.security_advisory).severity;
            const patched =
              alert.security_vulnerability &&
              object(alert.security_vulnerability).first_patched_version;
            items.push({
              number: alert.number,
              priority:
                severity === "critical" ? "urgent" : severity === "high" ? "high" : "normal",
              action: patched ? "upgrade" : "investigate",
            });
          }
        }
        if (result.next) {
          if (!result.cursor || seen.has(result.cursor)) break;
          seen.add(result.cursor);
          cursor = result.cursor;
        } else {
          const order = { urgent: 0, high: 1, normal: 2 };
          items.sort((a, b) => order[a.priority] - order[b.priority]);
          return { coverage: "current", items };
        }
      }
      return { coverage: "partial", items };
    } catch (error) {
      return {
        coverage:
          error instanceof GitHubStatusError && [401, 403, 404, 409, 422].includes(error.status)
            ? "unavailable"
            : "incomplete",
        items,
      };
    }
  }
  const [secrets, dependencies] = await Promise.all([read(true), read(false)]);
  return { secrets, dependencies };
}
