import { json } from "../connectors/http.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import { proxyKeys, proxyPrefix, validateProxy } from "../proxy.ts";

export function actionsSecrets(
  { repo, repoId }: { repo: string; repoId: number },
  providers: string[],
  modelKeys: string[],
  request: typeof fetch = fetch,
  selected = [repoId],
) {
  ok(positiveId(repoId) && /^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo));
  const org = repo.slice(0, repo.indexOf("/"));
  const fields = new Set([
    ...modelKeys,
    ...providers.flatMap((provider) => proxyKeys.map((key) => proxyPrefix(provider) + key)),
  ]);
  ok(
    selected.includes(repoId) &&
      selected.length <= 100 &&
      selected.every(positiveId) &&
      new Set(selected).size === selected.length,
  );
  for (const name of fields) ok(/^HEXYBOT_[A-Z0-9_]+$/.test(name));
  return {
    html(token: string) {
      return `<details><summary>Save to GitHub Actions · ${repo}</summary>
 <p>Enter a new value. Gateway settings stay unchanged. Any workflow with access can use these secrets. For protected jobs, use <a href="https://github.com/${repo}/settings/environments">environment secrets</a> instead.</p>
 <form method="post" action="/operator/codex" autocomplete="off">
 <input type="hidden" name="token" value="${token}">
 <label>Destination<select name="destination" required><option value="">Choose where to save</option><option value="repository">Repository · ${repo}</option><option value="organization">Organization · ${org} · repository IDs ${selected.join(", ")}</option></select></label>
 <p>For private repositories on GitHub Free choose Repository. Organization saves require an owner and apply to all IDs shown above.</p>
 <label>Secret<select name="name" required><option value="">Choose a secret</option>${Array.from(fields, (name) => `<option>${name}</option>`).join("")}</select></label>
 <label>New value<input type="password" autocomplete="new-password" name="value" maxlength="4096" required></label>
 <button name="action" value="publish-secret">Save to GitHub</button> <small>Replaces the selected value if it exists.</small></form></details>`;
    },
    async save(
      token: string,
      name: string,
      value: string,
      current: () => boolean,
      destination: string,
    ) {
      ok(destination === "organization" || destination === "repository");
      const organization = destination === "organization";
      ok(
        fields.has(name) &&
          value.trim() &&
          value.length <= 4096 &&
          !/\p{Cc}/u.test(value) &&
          current(),
      );
      if (!modelKeys.includes(name) && !name.endsWith("_NO_PROXY")) validateProxy(value);
      const headers = {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      };
      const options = { headers, signal: AbortSignal.timeout(15000), redirect: "error" as const };
      async function get(path: string) {
        const response = await request(`https://api.github.com${path}`, options);
        ok(response.status === 200);
        return object(await json(response));
      }
      const path = organization ? `/orgs/${org}/actions/secrets` : `/repos/${repo}/actions/secrets`;
      if (organization) {
        const membership = await get(`/user/memberships/orgs/${org}`);
        ok(
          membership.state === "active" &&
            membership.role === "admin" &&
            String(object(membership.organization).login).toLowerCase() === org.toLowerCase(),
        );
        // Never silently change an existing organization's sharing policy.
        const existing = await request(`https://api.github.com${path}/${name}`, options);
        if (existing.status === 200) {
          ok(object(await json(existing)).visibility === "selected");
          const list = await get(`${path}/${name}/repositories?per_page=100`);
          const ids = Array.isArray(list.repositories)
            ? list.repositories.map((r) => object(r).id)
            : [];
          ok(list.total_count === selected.length && selected.every((id) => ids.includes(id)));
        } else {
          await existing.body?.cancel();
          ok(existing.status === 404);
        }
      }
      const { key, key_id } = await get(`${path}/public-key`);
      ok(typeof key === "string" && typeof key_id === "string" && key_id);
      const { default: sodium } = await import("libsodium-wrappers");
      await sodium.ready;
      const encrypted_value = Buffer.from(
        sodium.crypto_box_seal(value, Buffer.from(key, "base64")),
      ).toString("base64");
      ok(current());
      const response = await request(`https://api.github.com${path}/${name}`, {
        ...options,
        method: "PUT",
        body: JSON.stringify({
          encrypted_value,
          key_id,
          ...(organization ? { visibility: "selected", selected_repository_ids: selected } : {}),
        }),
      });
      await response.body?.cancel();
      ok(response.status === 201 || response.status === 204);
      return `Saved ${name} for ${organization ? `${org} · repository IDs ${selected.join(", ")}` : repo}. Reference it in the trusted workflow step.<pre>env:\n  ${name}: \${{ secrets.${name} }}</pre>`;
    },
  };
}
