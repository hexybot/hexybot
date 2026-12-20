import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

import { test } from "node:test";
import { connect } from "../src/connectors/index.ts";

test("Linear verifies organization and team and redacts credentials", async () => {
  const config = { provider: "linear", tenant: "org", scope: "team", tokenEnv: "LINEAR_KEY" };
  const input = { tenant: "org", id: "ENG-1" };
  const request: typeof fetch = async (url, options) => {
    assert.equal(url, "https://api.linear.app/graphql");
    assert.equal(options?.redirect, "error");
    return Response.json({
      data: {
        organization: { id: "org" },
        issue: {
          id: "uuid",
          identifier: "ENG-1",
          team: { id: "team" },
          title: "example-key",
          description: null,
        },
      },
    });
  };
  assert.deepEqual(await connect("ticket", config, input, { LINEAR_KEY: "example-key" }, request), {
    id: "uuid",
    title: "[REDACTED]",
    description: "",
  });
  await assert.rejects(
    connect("ticket", { ...config, scope: "other" }, input, { LINEAR_KEY: "example-key" }, request),
  );
});

test("Trello checks the board organization and never puts credentials in the URL", async () => {
  const config = {
    provider: "trello",
    tenant: "org",
    scope: "board",
    tokenEnv: "TOKEN",
    keyEnv: "KEY",
  };
  const env = { TOKEN: "card-token", KEY: "card-key" };
  const request: typeof fetch = async (url, options) => {
    assert.doesNotMatch(String(url), /card-token|card-key/);
    assert.equal(
      new Headers(options?.headers).get("authorization"),
      'OAuth oauth_consumer_key="card-key", oauth_token="card-token"',
    );
    return Response.json(
      String(url).includes("/boards/")
        ? { id: "board", idOrganization: "org" }
        : { id: "card", idBoard: "board", name: "Card", desc: "card-token" },
    );
  };
  assert.deepEqual(await connect("ticket", config, { tenant: "org", id: "card" }, env, request), {
    id: "card",
    title: "Card",
    description: "[REDACTED]",
  });
  await assert.rejects(
    connect(
      "ticket",
      { ...config, tenant: "other" },
      { tenant: "other", id: "card" },
      env,
      request,
    ),
    /identity mismatch/,
  );
});

test("It's a Plan validates the configured response mapping and hides request failures", async () => {
  const config = {
    provider: "itsaplan",
    tenant: "org",
    scope: "project",
    tokenEnv: "TOKEN",
    endpoint: "https://tracker.example.test/tickets/",
    fields: {
      id: "key",
      tenant: "org",
      scope: "project",
      title: "summary",
      description: "details",
    },
  };
  const env = { TOKEN: "example-token" };
  const input = { tenant: "org", id: "T-1" };
  const request: typeof fetch = async (url) => {
    assert.equal(String(url), "https://tracker.example.test/tickets/T-1");
    return Response.json({
      key: "T-1",
      org: "org",
      project: "project",
      summary: "Summary",
      details: "Details",
    });
  };
  assert.deepEqual(await connect("ticket", config, input, env, request), {
    id: "T-1",
    title: "Summary",
    description: "Details",
  });
  await assert.rejects(
    connect("ticket", config, input, env, async () => {
      throw new Error(env.TOKEN);
    }),
    { message: "Connector request failed" },
  );
  await assert.rejects(
    connect("ticket", config, input, env, async () => new Response("x".repeat(262_145))),
    /exceeded limits/,
  );
});

test("webhook verification binds raw body, callback, actor and tenant", async () => {
  const env = { SIGNING_KEY: "example-signing-key" };
  const config = {
    provider: "trello",
    tenant: "org",
    scope: "board",
    actorIds: ["actor"],
    callbackUrl: "https://hooks.example.test/trello",
    signingSecretEnv: "SIGNING_KEY",
  };
  const body = JSON.stringify({
    model: { id: "board", idOrganization: "org" },
    action: {
      id: "action",
      idMemberCreator: "actor",
      data: { board: { id: "board" }, card: { id: "card" } },
    },
  });
  const signature = createHmac("sha1", env.SIGNING_KEY)
    .update(body)
    .update(config.callbackUrl)
    .digest("base64");
  const input = { tenant: "org", body, signature };
  assert.deepEqual(await connect("webhook", config, input, env), {
    verified: true,
    actorId: "actor",
    ticketId: "card",
    eventId: "action",
  });
  await assert.rejects(
    connect("webhook", config, { ...input, body: `${body} ` }, env),
    /signature/,
  );
  await assert.rejects(
    connect("webhook", { ...config, callbackUrl: `${config.callbackUrl}/` }, input, env),
    /signature/,
  );
  await assert.rejects(connect("webhook", { ...config, actorIds: [] }, input, env), /actor/);
  await assert.rejects(
    connect("webhook", { ...config, tenant: "other" }, { ...input, tenant: "other" }, env),
    /identity/,
  );
});

test("Linear verifies the signed freshness timestamp", async () => {
  const env = { KEY: "example-signing-key" };
  const config = {
    provider: "linear",
    tenant: "org",
    scope: "team",
    actorIds: ["actor"],
    webhookId: "hook",
    signingSecretEnv: "KEY",
  };
  const payload = (timestamp: number) => {
    const body = JSON.stringify({
      organizationId: "org",
      webhookId: "hook",
      webhookTimestamp: timestamp,
      type: "Issue",
      actor: { id: "actor" },
      data: { id: "issue", teamId: "team" },
    });
    return {
      tenant: "org",
      body,
      signature: createHmac("sha256", env.KEY).update(body).digest("hex"),
    };
  };
  assert.deepEqual(await connect("webhook", config, payload(Date.now()), env), {
    verified: true,
    actorId: "actor",
    ticketId: "issue",
  });
  await assert.rejects(connect("webhook", config, payload(0), env), /Stale/);
});

test("MCP uses fixed arguments and a bounded stream, rejects other calls before fetching", async () => {
  const config = {
    tenant: "org",
    endpoint: "https://gateway.example.test/mcp",
    tokenEnv: "TOKEN",
    tools: { read_project: { readOnly: true, arguments: { project: "example" } } },
  };
  const env = { TOKEN: "example-token" };
  const methods: string[] = [];
  const request: typeof fetch = async (_url, options) => {
    assert.equal(options?.redirect, "error");
    assert.ok(options?.signal);
    const call = JSON.parse(String(options?.body));
    methods.push(call.method);
    if (call.method === "initialize") {
      return Response.json(
        {
          jsonrpc: "2.0",
          id: 1,
          result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } },
        },
        { headers: { "Mcp-Session-Id": "example-session" } },
      );
    }
    assert.equal(new Headers(options?.headers).get("mcp-session-id"), "example-session");
    if (call.method === "notifications/initialized") return new Response(null, { status: 202 });
    assert.deepEqual(call.params, { name: "read_project", arguments: { project: "example" } });
    const data = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      result: {
        content: [
          {
            type: "text",
            text: `example-token example-session ${Buffer.from(env.TOKEN).toString("base64")} ${Buffer.from("example-session").toString("base64url")}`,
          },
        ],
      },
    });
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${data}\n\n`));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  await assert.rejects(
    connect("mcp", config, { tenant: "other", tool: "read_project" }, env, request),
    /identity/,
  );
  await assert.rejects(
    connect("mcp", config, { tenant: "org", tool: "create_project" }, env, request),
    /allowed/,
  );
  await assert.rejects(
    connect("mcp", config, { tenant: "org", tool: "read_project", arguments: {} }, env, request),
    /allowed/,
  );
  assert.deepEqual(methods, []);
  assert.deepEqual(
    await connect("mcp", config, { tenant: "org", tool: "read_project" }, env, request),
    { content: [{ type: "text", text: "[REDACTED] [REDACTED] [REDACTED] [REDACTED]" }] },
  );
  assert.deepEqual(methods, ["initialize", "notifications/initialized", "tools/call"]);
});

test("Linear checks the optional exact project even inside an authorized team", async () => {
  const config = {
    provider: "linear",
    tenant: "org",
    scope: "team",
    project: "pilot",
    tokenEnv: "TOKEN",
  };
  const run = (project: unknown) =>
    connect(
      "ticket",
      config,
      { id: "ENG-1", tenant: "org" },
      { TOKEN: "synthetic" },
      async (_, init) => {
        const { query } = JSON.parse(String(init?.body));
        assert.match(query, /project \{ id \}/);
        return Response.json({
          data: {
            organization: { id: "org" },
            issue: {
              id: "uuid",
              identifier: "ENG-1",
              team: { id: "team" },
              project,
              title: "fixture",
              description: null,
            },
          },
        });
      },
    );
  await run({ id: "pilot" });
  await assert.rejects(run({ id: "other" }));
  await assert.rejects(run(null));
});
