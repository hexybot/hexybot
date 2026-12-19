import { positiveId, sameName } from "./rest.ts";

// Each caller supplies only the grant for the command it handles. An App bot's
// numeric user ID differs from its App ID and from the installation ID.
export type PeerGrant = { self: number; allowed: unknown };

export function permittedPeer(user: Record<string, unknown>, actor: string, grant?: PeerGrant) {
  return (
    user.type === "Bot" &&
    positiveId(user.id) &&
    sameName(user.login, actor) &&
    /^[a-z0-9][a-z0-9-]*\[bot\]$/i.test(actor) &&
    !sameName(actor, "github-actions[bot]") &&
    positiveId(grant?.self) &&
    user.id !== grant.self &&
    Array.isArray(grant.allowed) &&
    grant.allowed.every(positiveId) &&
    grant.allowed.includes(user.id)
  );
}
