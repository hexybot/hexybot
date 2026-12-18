import assert from "node:assert/strict";
import test from "node:test";
import { githubLogin } from "../src/automation/operator-login.ts";

test("operator login binds the browser, app installation and current repository admin permission", async () => {
  let admin = true,
    repo = 701;
  const requests: string[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    requests.push(url);
    assert.equal(init?.redirect, "error");
    if (url === "https://github.com/login/oauth/access_token") {
      assert.ok(new URLSearchParams(String(init.body)).get("code_verifier"));
      return Response.json({ access_token: "synthetic", token_type: "bearer" });
    }
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer synthetic");
    assert.equal(
      url,
      "https://api.github.com/user/installations/302/repositories?per_page=25&page=1",
    );
    return Response.json({
      repositories: [{ id: repo, full_name: "octo/example", permissions: { admin } }],
    });
  };
  const login = githubLogin(
    { repo: "octo/example", repoId: 701, installation: 302 },
    "https://bot.example",
    "Iv1.example",
    "s".repeat(40),
    request,
  );
  const start = login.start();
  const url = new URL(start.url);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  const state = url.searchParams.get("state") ?? "";
  await assert.rejects(login.finish("wrong", state, "mock"));
  assert.equal(requests.length, 0);
  const sid = await login.finish(start.cookie, state, "mock");
  await assert.rejects(login.finish(start.cookie, state, "mock"));
  await login.verify(sid);
  admin = false;
  await assert.rejects(login.verify(sid));
  admin = true;
  await assert.rejects(login.verify(sid));
  repo = 999;
  const other = login.start();
  await assert.rejects(
    login.finish(other.cookie, new URL(other.url).searchParams.get("state") ?? "", "mock"),
  );
  assert.throws(() =>
    githubLogin(
      { repo: "octo/example", repoId: 701, installation: 302 },
      "http://bot.example",
      "id",
      "s".repeat(40),
      request,
    ),
  );
});
