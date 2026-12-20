import { json, record, secret, send, string } from "./connectors/http.ts";
import { requireValue as ok } from "./github/rest.ts";
import { checkPublication } from "./security-scan.ts";

export function linearDesk(
  c: { organization: string; team: string; project: string; create: boolean },
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
) {
  const token = secret(env, "CHAT_LINEAR");
  async function query(query: string, variables: object) {
    const result = record(
      await json(
        await send(request, "https://api.linear.app/graphql", {
          method: "POST",
          headers: { Authorization: token, "Content-Type": "application/json" },
          body: JSON.stringify({ query, variables }),
        }),
      ),
    );
    ok(!Object.hasOwn(result, "errors"));
    return record(result.data);
  }
  const fields = "id identifier team{id visibility} project{id} state{type}";
  function inspect(value: unknown, id: string) {
    const issue = record(value),
      team = record(issue.team);
    ok(
      issue.id === id &&
        team.id === c.team &&
        team.visibility === "private" &&
        record(issue.project).id === c.project,
    );
    const identifier = string(issue.identifier),
      state = string(record(issue.state).type);
    ok(/^[A-Z0-9_]{1,32}-[1-9]\d{0,12}$/.test(identifier) && /^[a-z]{1,32}$/.test(state));
    return { identifier, state };
  }
  async function lookup(id: string) {
    const data = await query(
      `query($team:String!,$project:String!,$id:ID!){
organization{id} team(id:$team){id visibility} project(id:$project){id}
issues(first:2,includeArchived:true,filter:{id:{eq:$id}}){nodes{${fields}} pageInfo{hasNextPage}}}`,
      { team: c.team, project: c.project, id },
    );
    const team = record(data.team);
    ok(
      record(data.organization).id === c.organization &&
        team.id === c.team &&
        team.visibility === "private" &&
        record(data.project).id === c.project,
    );
    const { nodes, pageInfo } = record(data.issues);
    ok(Array.isArray(nodes) && nodes.length <= 1 && record(pageInfo).hasNextPage === false);
    return nodes.length ? inspect(nodes[0], id) : undefined;
  }
  async function create(id: string, title: string, description: string) {
    ok(c.create && description.length <= 12000);
    checkPublication(`${title}\n${description}`, token);
    const data = await query(
      `mutation($input:IssueCreateInput!){issueCreate(input:$input){success issue{${fields}}}}`,
      {
        input: {
          id,
          title,
          description,
          teamId: c.team,
          projectId: c.project,
          useDefaultTemplate: false,
        },
      },
    );
    const result = record(data.issueCreate);
    ok(result.success === true);
    return inspect(result.issue, id);
  }
  return { lookup, create };
}
