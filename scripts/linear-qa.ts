import { open } from "node:fs/promises";
import { json, parse, record, secret, send } from "../src/connectors/http.ts";
import { Rest } from "../src/github/rest.ts";
import { linearQa } from "../src/linear-qa.ts";

async function run() {
  const env = process.env;
  const repository = env.GITHUB_REPOSITORY ?? "";
  const policy = env.HEXYBOT_LINEAR_QA_POLICY ?? "";
  if (
    env.GITHUB_EVENT_NAME !== "repository_dispatch" ||
    env.HEXYBOT_LINEAR_QA !== "true" ||
    !/^[\w-]+\/[\w.-]+$/.test(repository) ||
    policy.length > 8192
  ) {
    throw new Error();
  }

  const eventFile = await open(env.GITHUB_EVENT_PATH ?? "", "r");
  let event: unknown;
  try {
    const buffer = Buffer.alloc(128 * 1024 + 1);
    const { bytesRead } = await eventFile.read(buffer);
    if (bytesRead >= buffer.length) throw new Error();
    event = parse(buffer.toString("utf8", 0, bytesRead));
  } finally {
    await eventFile.close();
  }

  const github = new Rest(secret(env, "GH_TOKEN"), fetch);
  const token = secret(env, "LINEAR_API_KEY");
  async function query(query: string, variables: object) {
    const response = record(
      await json(
        await send(fetch, "https://api.linear.app/graphql", {
          method: "POST",
          headers: { Authorization: token, "Content-Type": "application/json" },
          body: JSON.stringify({ query, variables }),
        }),
      ),
    );
    if (Object.hasOwn(response, "errors")) throw new Error();
    return record(response.data);
  }

  const issueFields = "id team { id visibility }";
  const status = await linearQa(event, parse(policy), {
    repository: async () => (await github.json(`/repos/${repository}`)).data,
    scope: (id) =>
      query("query($id: String!) { organization { id } team(id: $id) { id visibility } }", { id }),
    async lookup(id) {
      const data = await query(
        `query($id: ID!) {
          issues(first: 2, includeArchived: true, filter: { id: { eq: $id } }) {
            nodes { ${issueFields} }
            pageInfo { hasNextPage }
          }
        }`,
        { id },
      );
      const { nodes, pageInfo } = record(data.issues);
      if (!Array.isArray(nodes) || nodes.length > 1 || record(pageInfo).hasNextPage !== false)
        throw new Error();
      if (nodes.length === 1) return record(nodes[0]);
      return undefined;
    },
    async create(input) {
      const data = await query(
        `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${issueFields} } } }`,
        { input: { ...input, useDefaultTemplate: false } },
      );
      const result = record(data.issueCreate);
      if (result.success !== true) throw new Error();
      return result.issue;
    },
  });
  console.log(`Linear QA intake ${status}.`);
}

try {
  await run();
} catch {
  console.error("Linear QA intake failed.");
  process.exitCode = 1;
}
