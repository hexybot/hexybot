import { chunks, record, secret, send } from "../connectors/http.ts";
import { deepWiki, mcp } from "../connectors/mcp.ts";
import { requireValue as ok } from "../github/rest.ts";
import { type Kind, labels, type Plan } from "./policy.ts";
import { engines, excerpt, LookupLimit, type Provider, SearchCache, search } from "./search.ts";

export {
  localKnowledge,
  lookupKeys,
  type Plan,
  planKnowledge,
  repositorySettings,
  selectKnowledge,
} from "./policy.ts";

type Entry = Plan["entries"][number];
type Usage = { kind: Kind; providers?: Provider[]; status: "used" | "unavailable" | "limit" };
export type Knowledge = {
  evidence: { kind: Kind; text: string; package?: string; requestedVersion?: string }[];
  usage: Usage[];
};

function toolText(data: unknown, key?: string) {
  const { content } = record(data);
  ok(Array.isArray(content));
  return excerpt(
    content
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("\n"),
    key,
  );
}
async function lookup(
  s: Entry,
  scope: Plan["scope"],
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
) {
  if (s.kind === "skill") return s.name + "\n" + s.body;
  if ("pkg" in s) {
    const query = [s.pkg, s.version, s.topic].filter(Boolean).join(" ");
    if (s.kind === "deepwiki" && s.repo) return toolText(await deepWiki(request, s.repo, query));
    if (s.kind === "context7" && s.library) {
      const key = secret(env, "CONTEXT7_API_KEY");
      const url = new URL("https://context7.com/api/v2/context");
      url.searchParams.set("libraryId", s.library);
      url.searchParams.set("query", query);
      if (s.version) url.searchParams.set("version", s.version);
      const res = await send(request, url, { headers: { Authorization: "Bearer " + key } });
      let text = "";
      for await (const chunk of chunks(res)) text += chunk;
      return excerpt(text, key);
    }
    throw new Error("Invalid source");
  }
  // Endpoint, arguments, permission, scope and token are one indivisible grant.
  // A repository can never redirect an organization credential to its own server.
  const shared = record(JSON.parse(env.HEXYBOT_MCP_CONNECTIONS || "{}"));
  const own = record(JSON.parse(env.HEXYBOT_REPOSITORY_MCP_CONNECTIONS || "{}"));
  const local = Object.hasOwn(own, s.id);
  ok(!local || !Object.hasOwn(shared, s.id));
  const grants = local ? own : shared;
  ok(scope.private && Object.hasOwn(grants, s.id));
  const grant = record(grants[s.id]);
  const { ownerId, repoIds, kind, endpoint, tool, readOnly, token } = grant;
  ok(
    ownerId === scope.ownerId &&
      Array.isArray(repoIds) &&
      (!local || repoIds.length === 1) &&
      repoIds.includes(scope.repoId) &&
      kind === s.kind &&
      typeof tool === "string" &&
      typeof token === "string" &&
      readOnly === true,
  );
  const result = await mcp(
    {
      endpoint,
      tokenEnv: "KEY",
      tools: { [tool]: { readOnly, arguments: record(grant.arguments) } },
    },
    { tool },
    { KEY: token },
    request,
  );
  return toolText(result, token);
}

export async function research(
  plan: Plan,
  env: NodeJS.ProcessEnv,
  request: typeof fetch = fetch,
  cache = new SearchCache(),
): Promise<Knowledge> {
  const evidence: Knowledge["evidence"] = [],
    usage: Usage[] = [];
  let calls = 0;
  const deadline = AbortSignal.timeout(10000);
  const bounded: typeof fetch = (url, init) => {
    deadline.throwIfAborted();
    return request(url, {
      ...init,
      signal: init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline,
    });
  };
  const requestForLookup = () => {
    if (calls >= plan.maxLookups || deadline.aborted) throw new LookupLimit();
    let started = false;
    return ((url, init) => {
      if (!started) {
        calls++;
        started = true;
      }
      return bounded(url, init);
    }) satisfies typeof fetch;
  };
  for (const entry of plan.entries) {
    const kind = entry.kind;
    try {
      const result =
        "search" in entry && entry.search
          ? await search(
              entry.search,
              plan.scope,
              [entry.pkg, entry.version, entry.topic].filter(Boolean).join(" "),
              env,
              requestForLookup,
              cache,
            )
          : {
              text: await lookup(
                entry,
                plan.scope,
                env,
                kind === "skill" ? bounded : requestForLookup(),
              ),
            };
      const item = {
        kind,
        text: result.text,
        ...("pkg" in entry ? { package: entry.pkg, requestedVersion: entry.version } : {}),
      };
      if (Buffer.byteLength(JSON.stringify([...evidence, item])) > 8192)
        usage.push({ kind, status: "limit" });
      else {
        evidence.push(item);
        usage.push({
          kind,
          status: "used",
          ...("providers" in result ? { providers: result.providers } : {}),
        });
      }
    } catch (error) {
      usage.push({ kind, status: error instanceof LookupLimit ? "limit" : "unavailable" });
    }
  }
  return { evidence, usage };
}

export function usageText(usage: Usage[]) {
  return usage.length
    ? "Additional context · " +
        usage
          .map(
            ({ kind, providers, status }) =>
              (providers ? providers.map((p) => engines[p].name).join(" + ") : labels[kind]) +
              " (" +
              status +
              ")",
          )
          .join(", ")
    : "";
}
export function validateUsage(raw: unknown, plan?: Plan): Usage[] {
  if (raw === undefined) {
    ok(!plan?.entries.length);
    return [];
  }
  ok(Array.isArray(raw) && plan && raw.length === plan.entries.length);
  return raw.map((item, index) => {
    const { kind, status } = record(item);
    const source = plan.entries[index];
    ok(
      source &&
        kind === source.kind &&
        (status === "used" || status === "limit" || status === "unavailable"),
    );
    if (kind === "web" && status === "used") {
      const { providers } = record(item);
      const options = "search" in source && source.search;
      ok(
        options &&
          Array.isArray(providers) &&
          providers.length &&
          providers.length <= (options.mode === "combine" ? options.providers.length : 1) &&
          new Set(providers).size === providers.length &&
          providers.every((p) => options.providers.includes(p)),
      );
      return { kind: source.kind, status, providers };
    }
    return { kind: source.kind, status };
  });
}
