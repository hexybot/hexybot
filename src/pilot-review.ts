import { appSlug } from "./app-identity.ts";
import { object, requireValue as ok, positiveId, Rest } from "./github/rest.ts";
import { GitHub } from "./github.ts";
import { phase } from "./phases.ts";
import { route } from "./review.ts";

// Only called inside pilot() after identity and private-sandbox verification.
export function syntheticReview(config: unknown, token: string, request: typeof fetch = fetch) {
  const { repo, repoId, kind, actor, head } = object(config);
  ok(
    kind === "pr" &&
      typeof repo === "string" &&
      /^[\w-]+\/[\w-]+$/.test(repo) &&
      positiveId(repoId) &&
      positiveId(actor) &&
      typeof head === "string",
  );
  return async (n: number, track: (value: unknown) => void) => {
    const rest = new Rest(token, request);
    const root = `/repos/${repo}`;
    const item = object((await rest.json(`${root}/pulls/${n}`)).data);
    ok(
      item.draft === true &&
        object(item.head).sha === head &&
        object(object(item.head).repo).id === repoId &&
        object(item.user).id === actor,
    );
    const comment = object(
      (await rest.json(`${root}/issues/${n}/comments`, { body: `@${appSlug} review` })).data,
    );
    track(comment);
    const user = object(comment.user);
    ok(typeof user.login === "string");
    let permitted = true;
    const ctx = {
      repo,
      actor: user.login,
      triggeringActor: user.login,
      event: {
        action: "created",
        repository: { full_name: repo, id: repoId },
        issue: { number: n, pull_request: {} },
        comment,
        sender: user,
      },
      access: async (pull: Record<string, unknown>) => {
        ok(permitted && pull.number === n && object(pull.head).sha === head);
        return "synthetic-review";
      },
    };
    const common = { ctx, id: String(comment.id), config: route("command-code", "synthetic-test") };
    const api = new GitHub(token, async (url, init) => {
      const response = await request(url, init);
      if (init?.method === "POST" && response.status === 201) track(await response.clone().json());
      return response;
    });
    const packet = await phase({ ...common, step: "prepare", api });
    let calls = 0;
    const report = await phase({
      ...common,
      step: "reason",
      packet,
      engine: async (_, data) => {
        ++calls;
        ok(data.includes("Math.max") && !data.includes("hexybot.json"));
        return JSON.stringify({
          findings: [
            {
              path: "fixture.ts",
              line: 1,
              severity: "high",
              title: "Synthetic minimum regression",
              evidence: "For inputs 1 and 2 the function returns 2.",
              suggestion: "Return the smaller argument.",
            },
          ],
        });
      },
    });
    ok(calls === 1);
    const publish = () => phase({ ...common, step: "publish", api, report });
    permitted = false;
    let refused = false;
    try {
      await publish();
    } catch {
      refused = true;
    }
    ok(refused);
    permitted = true;
    await publish();
    const rows = (await rest.json(`${root}/issues/${n}/comments?per_page=100`)).data;
    ok(
      Array.isArray(rows) &&
        rows.length === 2 &&
        rows[0].id === comment.id &&
        rows[1].body.includes("Synthetic minimum regression") &&
        rows[1].body.includes(head.slice(0, 12)),
    );
  };
}
