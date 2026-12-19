import { object, requireValue as ok } from "../github/rest.ts";
import { parseConfig } from "./index.ts";

// Walk tree entries so neither component can be a symlink. Never resolve
// configuration through a moving branch, the PR head or a download URL.
export async function repositoryPolicy(
  read: (path: string) => Promise<Record<string, unknown>>,
  base: string,
) {
  const sha = (v: unknown) => {
    ok(typeof v === "string" && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(v));
    return v;
  };
  const commit = await read("/git/commits/" + sha(base));
  ok(commit.sha === base);
  let id = sha(object(commit.tree).sha);
  for (const path of [".hexybot", "config.json"]) {
    const tree = await read("/git/trees/" + id);
    ok(tree.sha === id && tree.truncated === false && Array.isArray(tree.tree));
    const row = tree.tree.map(object).find((item) => item.path === path);
    if (!row) return;
    ok(
      path === ".hexybot"
        ? row.mode === "040000" && row.type === "tree"
        : (row.mode === "100644" || row.mode === "100755") &&
            row.type === "blob" &&
            typeof row.size === "number" &&
            row.size <= 32768,
    );
    id = sha(row.sha);
  }
  const blob = await read("/git/blobs/" + id);
  ok(
    blob.sha === id &&
      blob.encoding === "base64" &&
      typeof blob.content === "string" &&
      blob.content.length <= 48000,
  );
  const bytes = Buffer.from(blob.content, "base64");
  ok(
    bytes.length === blob.size && bytes.toString("base64") === blob.content.replace(/[\r\n]/g, ""),
  );
  return parseConfig(bytes);
}
