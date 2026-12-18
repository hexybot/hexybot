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

test("one GitHub session lists only installed admin repos and rechecks the selected repo", async () => {
  let admin = true;
  const repos = [
    { repo: "org/one", repoId: 1, installation: 8 },
    { repo: "org/two", repoId: 2, installation: 8 },
    { repo: "org/three", repoId: 3, installation: 9 },
  ];
  const login = githubLogin(
    undefined,
    "https://bot.example",
    "Iv1.example",
    "s".repeat(40),
    async (input) => {
      const url = new URL(String(input));
      if (url.hostname === "github.com")
        return Response.json({ access_token: "synthetic", token_type: "bearer" });
      if (url.pathname === "/user/installations")
        return Response.json({ installations: [{ id: 8 }] });
      assert.equal(url.pathname, "/user/installations/8/repositories");
      return Response.json({
        repositories: [
          { id: 1, full_name: "org/one", permissions: { admin } },
          { id: 2, full_name: "org/two", permissions: { admin: false } },
        ],
      });
    },
  );
  const flow = login.start();
  const id = await login.finish(
    flow.cookie,
    new URL(flow.url).searchParams.get("state") ?? "",
    "mock",
  );
  assert.deepEqual(await login.visible(id, repos), [repos[0]]);
  await login.verify(id, repos[0]);
  admin = false;
  await assert.rejects(login.verify(id, repos[0]));
});
