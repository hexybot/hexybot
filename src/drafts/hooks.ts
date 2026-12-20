// Only fixed labels may reach public verification text. Never interpret hook commands.
const markers = [
  ["Husky", /^\.husky\/[\w-]+$|^\.huskyrc(?:\.\w+)?$/, "husky"],
  ["pre-commit", /^\.pre-commit-config\.ya?ml$/],
  ["Lefthook", /^\.?lefthook\.(?:ya?ml|json|toml)$/],
  ["lint-staged", /^(?:\.lintstagedrc(?:\.\w+)?|lint-staged\.config\.\w+)$/, "lint-staged"],
  ["simple-git-hooks", /^\.?simple-git-hooks\.(?:json|[cm]?js)$/, "simple-git-hooks"],
  ["commitlint", /^(?:\.commitlintrc(?:\.\w+)?|commitlint\.config\.\w+)$/, "commitlint"],
  ["Git hooks", /^\.githooks\/(?:pre-commit|prepare-commit-msg|commit-msg|pre-push)$/],
] as const;

export function hookTooling(files: Iterable<{ path: string; mode: string }>, manifest?: string) {
  const paths = Array.from(files)
    .filter((f) => f.mode === "100644" || f.mode === "100755")
    .map((f) => f.path);
  let keys: string[] = [];
  if (manifest) {
    try {
      keys = Object.keys(JSON.parse(manifest) ?? {});
    } catch {
      // Invalid package metadata does not suppress independent file signals.
    }
  }
  return markers.flatMap(([name, pattern, key]) =>
    (key && keys.includes(key)) || paths.some((path) => pattern.test(path)) ? [name] : [],
  );
}
