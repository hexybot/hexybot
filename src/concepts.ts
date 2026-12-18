// Small local vocabulary for code search and conservative review hints.
const groups = [
  ["auth", "authenticate", "authentication", "login", "signin", "logon"],
  ["authorize", "authorization", "permission", "permissions", "access"],
  ["crash", "panic", "exception", "throw"],
  ["null", "nil", "undefined", "nullable"],
  ["delete", "deletion", "remove", "removal"],
  ["create", "insert", "creation", "add"],
  ["payment", "payments", "billing", "invoice", "checkout"],
  ["cache", "memoize", "memoization"],
  ["concurrent", "concurrency", "parallel", "race"],
  ["encrypt", "encryption", "encrypted"],
  ["retry", "retries", "backoff"],
  ["timeout", "deadline", "timeouts"],
  ["parse", "parsing", "parser"],
  ["validate", "validation", "validator"],
  ["database", "db", "storage", "sql"],
  ["save", "persist", "persistence", "write"],
];
const vocabulary = new Map(
  groups.flatMap((group) => group.map((term) => [term, group[0] ?? term] as const)),
);
const ignored = new Set(
  "the a an and is are be can in of to with how why what does when for this that from into on as or".split(
    " ",
  ),
);
export function concepts(text: string) {
  const tokens =
    text
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .match(/[a-z][a-z0-9]+/g) ?? [];
  return [
    ...new Set(tokens.filter((t) => !ignored.has(t)).map((t) => vocabulary.get(t) ?? t)),
  ].sort();
}
