import { sign } from "node:crypto";
import { json } from "../connectors/http.ts";
import { GitHubStatusError, object, requireValue as ok, positiveId } from "./rest.ts";

export async function mintAppToken(
  appId: number,
  installation: number,
  repoId: number,
  pem: string,
  permissions: Record<string, "read" | "write">,
  request: typeof fetch = fetch,
) {
  ok(positiveId(appId) && positiveId(installation) && positiveId(repoId) && pem.length > 0);
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({ iat: now - 60, exp: now + 480, iss: String(appId) });
  const jwt = `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), pem).toString("base64url")}`;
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
  );
  if (response.status !== 201) throw new GitHubStatusError(response.status, "App token mint");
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
