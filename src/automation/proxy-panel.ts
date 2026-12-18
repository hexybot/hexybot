import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { requireValue as ok } from "../github/rest.ts";
import { proxyKeys, proxyPrefix, proxySettings, validateProxy } from "../proxy.ts";

type Scope = { db: DatabaseSync; tenant: string; repo: string };

export function proxyPanel(providers: string[], env: NodeJS.ProcessEnv, scope?: Scope) {
  const enabled = !scope || env.HEXYBOT_DASHBOARD_PROXIES === "true";
  const editable = new Set<string>();
  const names = [...new Set(providers)];
  const keyFor = (name: string) => {
    const secret = env.HEXYBOT_STATE_SECRET;
    ok(scope && secret && secret.length >= 32);
    return createHmac("sha256", secret)
      .update(JSON.stringify(["gateway-proxy-v1", scope.tenant, name]))
      .digest();
  };
  function apply(name: string, values: NodeJS.ProcessEnv) {
    for (const k of proxyKeys) {
      const field = proxyPrefix(name) + k;
      if (values[k]) env[field] = values[k];
      else delete env[field];
    }
  }
  if (enabled && scope)
    scope.db.exec(
      "CREATE TABLE IF NOT EXISTS provider_proxy(tenant TEXT, provider TEXT, data BLOB, PRIMARY KEY(tenant,provider))",
    );
  for (const name of names) {
    ok(/^[a-z0-9/-]+$/.test(name));
    if (Object.keys(proxySettings(name, env)).length) continue;
    editable.add(name);
    if (!enabled || !scope) continue;
    const row = scope.db
      .prepare("SELECT data FROM provider_proxy WHERE tenant=? AND provider=?")
      .get(scope.tenant, name);
    if (row) {
      const data = row.data as Uint8Array;
      const decipher = createDecipheriv("aes-256-gcm", keyFor(name), data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      apply(
        name,
        JSON.parse(
          Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString(),
        ),
      );
    }
  }
  return {
    save(name: string, form: URLSearchParams, clear: boolean) {
      ok(enabled && editable.has(name));
      const values: NodeJS.ProcessEnv = {};
      if (!clear) {
        for (const k of proxyKeys) {
          const value = form.get(k)?.trim();
          if (!value) continue;
          ok(value.length <= 1024 && !/\p{Cc}/u.test(value));
          if (k !== "NO_PROXY") validateProxy(value);
          values[k] = value;
        }
        ok(values.HTTP_PROXY || values.HTTPS_PROXY || values.ALL_PROXY);
      }
      if (scope) {
        if (clear)
          scope.db
            .prepare("DELETE FROM provider_proxy WHERE tenant=? AND provider=?")
            .run(scope.tenant, name);
        else {
          const iv = randomBytes(12);
          const cipher = createCipheriv("aes-256-gcm", keyFor(name), iv);
          const body = Buffer.concat([cipher.update(JSON.stringify(values)), cipher.final()]);
          scope.db
            .prepare("INSERT OR REPLACE INTO provider_proxy VALUES(?,?,?)")
            .run(scope.tenant, name, Buffer.concat([iv, cipher.getAuthTag(), body]));
        }
      }
      apply(name, values);
    },
    html(token: string) {
      const cards = names.map((name) => {
        const fields = Object.keys(proxySettings(name, env));
        const locked = !editable.has(name);
        const status = locked ? "Host environment" : fields.length ? "Saved" : "No override";
        const prefix = proxyPrefix(name);
        const form =
          enabled && !locked
            ? `<form method="post" action="/operator/codex" autocomplete="off">
       <input type="hidden" name="token" value="${token}"><input type="hidden" name="name" value="${name}">
       <p>Enter at least one HTTP or HTTPS proxy URL. Saving replaces all four fields. Blank fields are removed.</p>
       ${proxyKeys.map((k) => `<label>${k}<input type="password" autocomplete="new-password" maxlength="1024" name="${k}" placeholder="${k === "NO_PROXY" ? "localhost,.example.org" : "http://proxy.example:8080"}"></label>`).join("")}
       <button name="action" value="save-proxy">Save proxy</button>${fields.length ? '<button name="action" value="clear-proxy">Clear proxy</button>' : ""}</form>`
            : "";
        return `<details><summary>${name} · ${status}</summary><p>${fields.join(", ")}</p>${form}${locked ? "Set on the host. Remove the environment settings and restart to edit here." : ""}
       ${scope ? `<h3>GitHub Actions</h3><p>Add only the secrets you use to the model step’s environment.</p><pre style="overflow:auto">env:\n${proxyKeys.map((k) => `  ${prefix}${k}: \${{ secrets.${prefix}${k} }}`).join("\n")}</pre>` : ""}</details>`;
      });
      return `<h2>Provider proxies</h2>${scope ? `<p>Gateway jobs use host settings or encrypted settings saved here. GitHub Actions runs separately. Manage <a href="https://github.com/${scope.repo}/settings/secrets/actions">Actions secrets for ${scope.repo}</a> on GitHub. Organization secrets must grant this repository access. Nothing is synced.</p>${enabled ? "" : "<p>To allow trusted admins to edit gateway proxies, set HEXYBOT_DASHBOARD_PROXIES=true on the host and restart.</p>"}` : "<p>Changes apply only to sign-ins and tests until this local panel closes.</p>"}${cards.join("")}`;
    },
  };
}
