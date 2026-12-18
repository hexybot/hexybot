import assert from "node:assert/strict";
import test from "node:test";
import sodium from "libsodium-wrappers";
import { actionsSecrets } from "../src/automation/actions-secrets.ts";

test("only active organization admins publish sealed secrets to the current repository", async () => {
  await sodium.ready;
  const keys = sodium.crypto_box_keypair();
  let admin = false,
    current = true,
    writes = 0;
  const request: typeof fetch = async (input, init) => {
    const path = String(input);
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer synthetic");
    if (path === "https://api.github.com/repos/octo/project/actions/secrets/public-key")
      return Response.json({ key_id: "123", key: Buffer.from(keys.publicKey).toString("base64") });
    if (path === "https://api.github.com/repos/octo/project/actions/secrets/HEXYBOT_MODEL_KEY") {
      const body = JSON.parse(String(init.body));
      assert.equal(body.visibility, undefined);
      assert.equal(body.selected_repository_ids, undefined);
      return new Response(null, { status: 201 });
    }
    if (path === "https://api.github.com/user/memberships/orgs/octo")
      return Response.json({
        state: "active",
        role: admin ? "admin" : "member",
        organization: { login: "octo" },
      });
    if (path === "https://api.github.com/orgs/octo/actions/secrets/public-key")
      return Response.json({ key_id: "123", key: Buffer.from(keys.publicKey).toString("base64") });
    assert.equal(
      path,
      "https://api.github.com/orgs/octo/actions/secrets/HEXYBOT_PI_DEEPSEEK_HTTPS_PROXY",
    );
    if (!init?.method) return new Response(null, { status: 404 });
    assert.equal(init?.method, "PUT");
    const body = JSON.parse(String(init.body));
    assert.deepEqual(body.selected_repository_ids, [701]);
    assert.equal(body.visibility, "selected");
    assert.equal(body.key_id, "123");
    assert.doesNotMatch(String(init.body), /synthetic.invalid/);
    assert.equal(
      sodium.to_string(
        sodium.crypto_box_seal_open(
          Buffer.from(body.encrypted_value, "base64"),
          keys.publicKey,
          keys.privateKey,
        ),
      ),
      "http://synthetic.invalid",
    );
    writes++;
    return new Response(null, { status: 204 });
  };
  const publish = actionsSecrets(
    { repo: "octo/project", repoId: 701 },
    ["pi/deepseek"],
    ["HEXYBOT_MODEL_KEY"],
    request,
  );
  const save = (name = "HEXYBOT_PI_DEEPSEEK_HTTPS_PROXY") =>
    publish.save("synthetic", name, "http://synthetic.invalid", () => current, "organization");
  await publish.save("synthetic", "HEXYBOT_MODEL_KEY", "fake", () => true, "repository");
  await assert.rejects(save());
  admin = true;
  await assert.rejects(save("HEXYBOT_APP_PRIVATE_KEY"));
  await assert.rejects(save("HEXYBOT_OPENAI_HTTP_PROXY"));
  current = false;
  await assert.rejects(save());
  assert.equal(writes, 0);
  current = true;
  await save();
  assert.equal(writes, 1);
});

test("shared organization secrets require matching existing repository grants", async () => {
  await sodium.ready;
  const keys = sodium.crypto_box_keypair();
  let ids = [701, 703],
    writes = 0;
  const publish = actionsSecrets(
    { repo: "octo/project", repoId: 701 },
    [],
    ["HEXYBOT_MODEL_KEY"],
    async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.includes("memberships"))
        return Response.json({ state: "active", role: "admin", organization: { login: "octo" } });
      if (path.endsWith("/repositories"))
        return Response.json({ total_count: ids.length, repositories: ids.map((id) => ({ id })) });
      if (path.endsWith("/public-key"))
        return Response.json({ key_id: "1", key: Buffer.from(keys.publicKey).toString("base64") });
      if (init?.method === "PUT") {
        assert.deepEqual(JSON.parse(String(init.body)).selected_repository_ids, [701, 702]);
        writes++;
        return new Response(null, { status: 201 });
      }
      return Response.json({ visibility: "selected" });
    },
    [701, 702],
  );
  const run = () =>
    publish.save("synthetic", "HEXYBOT_MODEL_KEY", "mock", () => true, "organization");
  await assert.rejects(run());
  ids = [701, 702];
  await run();
  assert.equal(writes, 1);
});
