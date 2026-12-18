import { createHmac, timingSafeEqual } from "node:crypto";
import { https, id, limit, parse, record, redact, same, secret, string } from "./http.ts";

export function webhook(
  config: Record<string, unknown>,
  input: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
) {
  const body = string(input.body);
  if (Buffer.byteLength(body) > limit) throw new Error("Webhook body exceeded limits");
  const signature = string(input.signature);
  const key = secret(env, config.signingSecretEnv);
  const linear = config.provider === "linear";
  if (!linear && config.provider !== "trello") throw new Error("Unsupported webhook provider");
  const mac = createHmac(linear ? "sha256" : "sha1", key).update(body);
  if (!linear) {
    https(config.callbackUrl);
    mac.update(string(config.callbackUrl));
  }
  const expected = Buffer.from(mac.digest(linear ? "hex" : "base64"));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    throw new Error("Invalid webhook signature");
  const event = record(parse(body));
  const scope = id(config.scope);
  let actor: string;
  let ticketId: string;
  let eventId: string | undefined;
  if (linear) {
    same(event.organizationId, id(config.tenant));
    same(event.webhookId, id(config.webhookId));
    if (
      typeof event.webhookTimestamp !== "number" ||
      Math.abs(Date.now() - event.webhookTimestamp) > 60_000
    )
      throw new Error("Stale webhook");
    same(event.type, "Issue");
    const issue = record(event.data);
    same(issue.teamId, scope);
    actor = id(record(event.actor).id);
    ticketId = id(issue.id);
  } else {
    const model = record(event.model);
    same(model.id, scope);
    same(model.idOrganization, id(config.tenant));
    const action = record(event.action);
    const data = record(action.data);
    same(record(data.board).id, scope);
    actor = id(action.idMemberCreator);
    ticketId = id(record(data.card).id);
    eventId = id(action.id);
  }
  if (!Array.isArray(config.actorIds) || !config.actorIds.map(id).includes(actor))
    throw new Error("Unauthorized webhook actor");
  return {
    verified: true,
    actorId: redact(actor, [key]),
    ticketId: redact(ticketId, [key]),
    ...(eventId ? { eventId: redact(eventId, [key]) } : {}),
  };
}
