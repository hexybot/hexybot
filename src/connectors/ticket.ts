import { https, id, json, record, redact, same, secret, send, string } from "./http.ts";

export async function ticket(
  config: Record<string, unknown>,
  input: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
) {
  const tenant = id(config.tenant);
  const scope = id(config.scope);
  const requested = id(input.id);
  const token = secret(env, config.tokenEnv);
  const credentials = [token];
  let result: { id: unknown; title: unknown; description: unknown };
  switch (config.provider) {
    case "linear": {
      const authorization = config.oauth === true ? `Bearer ${token}` : token;
      const body = record(
        await json(
          await send(request, "https://api.linear.app/graphql", {
            method: "POST",
            headers: { authorization, "content-type": "application/json" },
            body: JSON.stringify({
              query:
                "query Ticket($id: String!) { organization { id } issue(id: $id) { id identifier title description team { id } } }",
              variables: { id: requested },
            }),
          }),
        ),
      );
      if (Object.hasOwn(body, "errors")) throw new Error("Linear query failed");
      const data = record(body.data);
      same(record(data.organization).id, tenant);
      const issue = record(data.issue);
      same(record(issue.team).id, scope);
      same(issue.id === requested ? issue.id : issue.identifier, requested);
      result = { id: issue.id, title: issue.title, description: issue.description };
      break;
    }
    case "trello": {
      const key = secret(env, config.keyEnv);
      credentials.push(key);
      if (![key, token].every((value) => /^[a-zA-Z0-9_-]+$/.test(value)))
        throw new Error("Invalid Trello credential");
      const options = {
        headers: { authorization: `OAuth oauth_consumer_key="${key}", oauth_token="${token}"` },
      };
      const card = record(
        await json(
          await send(
            request,
            `https://api.trello.com/1/cards/${requested}?fields=id,idBoard,name,desc,shortLink`,
            options,
          ),
        ),
      );
      same(card.idBoard, scope);
      same(card.id === requested ? card.id : card.shortLink, requested);
      const board = record(
        await json(
          await send(
            request,
            `https://api.trello.com/1/boards/${scope}?fields=id,idOrganization`,
            options,
          ),
        ),
      );
      same(board.id, scope);
      same(board.idOrganization, tenant);
      result = { id: card.id, title: card.name, description: card.desc };
      break;
    }
    case "itsaplan": {
      const base = https(config.endpoint);
      const fields = record(config.fields);
      const names = [fields.id, fields.tenant, fields.scope, fields.title, fields.description].map(
        id,
      );
      if (new Set(names).size !== names.length) throw new Error("Duplicate ticket fields");
      base.pathname = `${base.pathname.replace(/\/$/, "")}/${requested}`;
      const issue = record(
        await json(await send(request, base, { headers: { authorization: `Bearer ${token}` } })),
      );
      const [ticketId, organization, project, title, description] = names.map((name) =>
        Object.hasOwn(issue, name) ? issue[name] : undefined,
      );
      same(ticketId, requested);
      same(organization, tenant);
      same(project, scope);
      result = { id: ticketId, title, description };
      break;
    }
    default:
      throw new Error("Unsupported ticket provider");
  }
  if (result.description !== null && typeof result.description !== "string")
    throw new Error("Invalid ticket description");
  return {
    id: redact(id(result.id), credentials),
    title: redact(string(result.title), credentials),
    description: redact(result.description ?? "", credentials),
  };
}
