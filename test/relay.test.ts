import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { relay } from "../src/relay.ts";

const secret = "w".repeat(40);
const routes = [
  { installation: 1, repoId: 10, repo: "a/one", ref: "main" },
  { installation: 2, repoId: 20, repo: "b/two", ref: "stable" },
];
const env = {
  HEXYBOT_APP_ID: "9",
  HEXYBOT_WEBHOOK_SECRET: secret,
  HEXYBOT_PRIVATE_KEY: "fixture",
  HEXYBOT_ROUTES: JSON.stringify(routes),
};
function event(installation = 2, repoId = 20, key = secret) {
  const body = JSON.stringify({
    action: "closed",
    installation: { id: installation },
    repository: { id: repoId, full_name: "b/two" },
    pull_request: { number: 5, body: "secret example" },
  });
  return new Request("https://self.test/github", {
    method: "POST",
    body,
    headers: {
      "x-github-event": "pull_request",
      "x-hub-signature-256": `sha256=${createHmac("sha256", key).update(body).digest("hex")}`,
    },
  });
}
test("only authenticated workspace pairs can wake their own fixed GitHub workflow", async () => {
  const calls: string[] = [];
  const mint = async (
    _app: number,
    installation: number,
    repo: number,
    _pem: string,
    permissions: Record<string, string>,
  ) => {
    assert.deepEqual([installation, repo, permissions], [2, 20, { actions: "write" }]);
    return "temporary";
  };
  const request: typeof fetch = async (url, init) => {
    calls.push(String(url));
    assert.equal(new Headers(init?.headers).get("user-agent"), "HexyBot-Relay");
    if (init?.method === "POST") assert.deepEqual(JSON.parse(String(init.body)), { ref: "stable" });
    return new Response(null, { status: 204 });
  };
  assert.equal((await relay(event(2, 20, "wrong"), env, request, mint)).status, 401);
  assert.equal((await relay(event(1, 20), env, request, mint)).status, 204);
  assert.equal(calls.length, 0);
  assert.equal((await relay(event(), env, request, mint)).status, 202);
  assert.deepEqual(calls, [
    "https://api.github.com/repos/b/two/actions/workflows/hexybot-watch.yml/dispatches",
    "https://api.github.com/installation/token",
  ]);
});
test("ambiguous mappings fail closed and failed dispatches still revoke access", async () => {
  const methods: string[] = [];
  const request: typeof fetch = async (_, init) => {
    methods.push(String(init?.method));
    return new Response(null, { status: 503 });
  };
  const mint = async () => "temporary";
  const duplicate = { ...env, HEXYBOT_ROUTES: JSON.stringify([...routes, routes[1]]) };
  assert.equal((await relay(event(), duplicate, request, mint)).status, 502);
  assert.deepEqual(methods, []);
  assert.equal((await relay(event(), env, request, mint)).status, 502);
  assert.deepEqual(methods, ["POST", "DELETE"]);
});
