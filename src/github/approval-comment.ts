export function freshApprovalComment(createdAt: unknown, now = Date.now()) {
  if (typeof createdAt !== "string") return false;
  const created = Date.parse(createdAt);
  return created > now - 24 * 60 * 60 * 1000 && created <= now;
}
