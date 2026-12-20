import { sign } from "node:crypto";
import { configured } from "../app-identity.ts";
import { json, send } from "../connectors/http.ts";
import { checkTransientStatus, TransientRequestError } from "../transient.ts";
import { GitHubStatusError, object, requireValue as ok, positiveId } from "./rest.ts";

export class AppInstallationAccessError extends GitHubStatusError {
  constructor(status: number, permissions: Record<string, "read" | "write">) {
    super(status, "App token mint");
    const scopes = Object.entries(permissions)
      .map(([permission, level]) => `${permission.replaceAll("_", " ")}: ${level}`)
      .join(", ");
    const action =
      status === 401
        ? "Check that the configured App ID and private key belong to the same GitHub App."
        : "Check that the installation is active and includes this repository. Ask the account owner to approve any pending App permission changes.";
    this.message += ` Requested permissions (${scopes}). ${action}`;
  }
}

export function appJwt(appId: number, pem: string) {
  ok(positiveId(appId) && pem.length > 0);
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({ iat: now - 60, exp: now + 480, iss: String(appId) });
  return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), pem).toString("base64url")}`;
}

export async function mintAppToken(
  appId: number,
  installation: number,
  repoId: number,
  pem: string,
  permissions: Record<string, "read" | "write">,
  request: typeof fetch = fetch,
) {
  ok(positiveId(appId) && positiveId(installation) && positiveId(repoId) && pem.length > 0);
  const jwt = appJwt(appId, pem);
  if (configured) {
    const app = object(
      await json(
        await send(request, "https://api.github.com/app", {
          headers: { Authorization: `Bearer ${jwt}`, Accept: "application/vnd.github+json" },
        }),
      ),
    );
    ok(app.id === appId && app.slug === configured);
  }
  const response = await request(
    `https://api.github.com/app/installations/${installation}/access_tokens`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ repository_ids: [repoId], permissions }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    },
  ).catch((error: unknown) => {
    if (
      error instanceof TypeError ||
      (error instanceof DOMException && error.name === "TimeoutError")
    )
      throw new TransientRequestError("Could not reach the GitHub App token service.");
    throw error;
  });
  if (response.status !== 201) {
    let rateLimited =
      response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after");
    let accessDenied = [401, 404].includes(response.status);
    if ([403, 422].includes(response.status) && !rateLimited) {
      // GitHub can also return 403 for secondary rate limits without a retry header.
      const message = await json(response)
        .then((data) => object(data).message)
        .catch(() => undefined);
      if (response.status === 403 && typeof message === "string")
        rateLimited = /\bsecondary rate limit\b/i.test(message);
      accessDenied =
        typeof message === "string" &&
        [
          "resource not accessible by integration",
          "this installation has been suspended",
          "the permissions requested are not granted to this installation",
        ].includes(message.toLowerCase().replace(/\.$/, ""));
    } else {
      await response.body?.cancel().catch(() => {});
    }
    if (accessDenied && !rateLimited)
      throw new AppInstallationAccessError(response.status, permissions);
    if (response.status === 403 && rateLimited)
      throw new TransientRequestError("GitHub App token mint was rate limited.");
    checkTransientStatus(response.status);
    throw new GitHubStatusError(response.status, "App token mint");
  }
  const result = object(await json(response));
  ok(typeof result.token === "string" && result.token.length > 0);
  return result.token;
}

export async function revokeAppToken(token: string, request: typeof fetch = fetch) {
  const response = await request("https://api.github.com/installation/token", {
    method: "DELETE",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  await response.body?.cancel();
  ok(response.status === 204);
}
