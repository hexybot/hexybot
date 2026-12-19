import { constants } from "node:fs";
import { appendFile, open } from "node:fs/promises";
import { join } from "node:path";
import { json, parse, record, secret, send } from "../src/connectors/http.ts";
import { Rest } from "../src/github/rest.ts";
import { approvedQaRequest, linearQa, verifyDesignMediaArtifact } from "../src/linear-qa.ts";

async function readBounded(path: string, max: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const meta = await file.stat();
    if (!meta.isFile() || meta.size > max) throw new Error();
    const buffer = Buffer.alloc(max + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await file.read(buffer, total, buffer.length - total, null);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total > max) throw new Error();
    return buffer.subarray(0, total);
  } finally {
    await file.close();
  }
}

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

  const event = parse(
    (await readBounded(env.GITHUB_EVENT_PATH ?? "", 128 * 1024)).toString("utf8"),
  );
  const settings = parse(policy);
  const approved = approvedQaRequest(event, settings);
  const github = new Rest(secret(env, "GH_TOKEN"), fetch);
  const prefix = `/repos/${repository}`;
  const repositoryData = async () => (await github.json(prefix)).data;

  async function validateMedia() {
    const ref = approved.media;
    if (!ref) throw new Error();
    const [repo, artifact, run] = await Promise.all([
      repositoryData(),
      github.json(`${prefix}/actions/artifacts/${ref.artifact}`),
      github.json(`${prefix}/actions/runs/${ref.run}`),
    ]);
    return verifyDesignMediaArtifact(approved, repository, {
      repo,
      artifact: artifact.data,
      run: run.data,
    });
  }

  const prepare = process.argv[2] === "prepare";
  if (prepare && !approved.media) return;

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
  const provider: import("../src/linear-qa.ts").QaProvider = {
    repository: repositoryData,
    async evidence() {
      const ref = await validateMedia();
      const path = env.DESIGN_EVIDENCE_DIR;
      if (!path) throw new Error();
      const report = record(
        parse((await readBounded(join(path, "report.json"), 32 * 1024)).toString("utf8")),
      );
      const source = record(report.source);
      const sha = (value: unknown) => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
      if (
        report.version !== 1 ||
        source.run !== ref.run ||
        source.attempt !== ref.attempt ||
        !sha(source.base) ||
        !sha(source.head)
      )
        throw new Error();
      return Promise.all(ref.files.map((name) => readBounded(join(path, name), 256 * 1024)));
    },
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
  };
  if (prepare) {
    await linearQa(event, settings, provider, async ({ run, artifact }) => {
      await validateMedia();
      await appendFile(env.GITHUB_OUTPUT ?? "", `run=${run}\nartifact=${artifact}\n`);
    });
  } else {
    const status = await linearQa(event, settings, provider);
    console.log(`Linear QA intake ${status}.`);
  }
}

try {
  await run();
} catch {
  console.error("Linear QA intake failed.");
  process.exitCode = 1;
}
