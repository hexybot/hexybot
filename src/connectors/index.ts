import { id, record, same } from "./http.ts";
import { mcp } from "./mcp.ts";
import { ticket } from "./ticket.ts";
import { webhook } from "./webhook.ts";

export async function connect(
  operation: string,
  config: unknown,
  input: unknown,
  env: NodeJS.ProcessEnv,
  request: typeof fetch = fetch,
): Promise<unknown> {
  const settings = record(config);
  const payload = record(input);
  same(payload.tenant, id(settings.tenant));
  switch (operation) {
    case "ticket":
      return ticket(settings, payload, env, request);
    case "mcp":
      return mcp(settings, payload, env, request);
    case "webhook":
      return webhook(settings, payload, env);
    default:
      throw new Error("Unsupported connector operation");
  }
}
