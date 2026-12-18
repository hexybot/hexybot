import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { multiGateway } from "../src/automation/multi-gateway.ts";

test("one listener isolates repo dashboards, queues, removals and installation suspension", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-multi-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secret = "h".repeat(36);
  const env: NodeJS.ProcessEnv = {
    HEXYBOT_APP_ID: "22",
    HEXYBOT_PRIVATE_KEY: "fake",
    HEXYBOT_WEBHOOK_SECRET: secret,
    HEXYBOT_GITHUB_CLIENT_ID: "Iv.example",
    HEXYBOT_GITHUB_CLIENT_SECRET: "g".repeat(40),
    CMD_API_KEY: "ambient",
  };
  for (const [index, key] of ["one", "two", "three"].entries()) {
    writeFileSync(
      join(dir, `${key}.json`),
      JSON.stringify({
        enabled: true,
        mode: "triage",
        repo: `org/${key}`,
        repoId: index + 1,
        installation: index === 2 ? 9 : 8,
        owners: [22],
        maxCalls: 2,
      }),
    );
    const prefix = `HEXYBOT_REPO_${key.toUpperCase()}__`;
    env[`${prefix}HEXYBOT_STATE_SECRET`] = key.repeat(36);
    env[`${prefix}HEXYBOT_DASHBOARD_ORIGIN`] = `https://${key}.example`;
    env[`${prefix}CMD_API_KEY`] = `fake-${key}`;
  }
  assert.throws(() => multiGateway(dir, dir, { ...env, HEXYBOT_REPO_TWO__CMD_API_KEY: undefined }));
  assert.throws(() =>
    multiGateway(dir, dir, {
      ...env,
      HEXYBOT_REPO_TWO__HEXYBOT_DASHBOARD_ORIGIN: "https://one.example",
    }),
  );
  const group = multiGateway(dir, dir, env);
  t.after(() => group.close());
  await new Promise<void>((resolve) => group.server.listen(0, "127.0.0.1", resolve));
  const address = group.server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  const get = (host: string) =>
    new Promise<string>((resolve, reject) => {
      request({ host: "127.0.0.1", port, headers: { host }, path: "/operator/login" }, (res) => {
        res.resume();
        resolve(res.headers.location ?? String(res.statusCode));
      })
        .on("error", reject)
        .end();
    });
  assert.equal(await get("unknown.example"), "404");
  for (const name of ["one", "two"]) {
    const host = `${name}.example`;
    assert.equal(
      new URL(await get(host)).searchParams.get("redirect_uri"),
      `https://${host}/operator/callback`,
    );
  }
  async function send(event: string, payload: unknown, sign = secret) {
    const body = JSON.stringify(payload);
    return (
      await fetch(`http://127.0.0.1:${port}/github`, {
        method: "POST",
        headers: {
          "x-github-event": event,
          "x-hub-signature-256": `sha256=${createHmac("sha256", sign).update(body).digest("hex")}`,
        },
        body,
      })
    ).status;
  }
  const stopped = () =>
    group.queues.toSorted((a, b) => a.p.repoId - b.p.repoId).map((q) => q.stopped());
  const removal = { installation: { id: 8 }, repositories_removed: [{ id: 1 }] };
  assert.equal(await send("installation_repositories", removal, "invalid"), 400);
  assert.deepEqual(stopped(), [false, false, false]);
  assert.equal(await send("installation_repositories", removal), 202);
  assert.deepEqual(stopped(), [true, false, false]);
  assert.equal(await send("installation", { installation: { id: 8 }, action: "suspend" }), 202);
  assert.deepEqual(stopped(), [true, true, false]);
  assert.equal(await send("issues", { installation: { id: 9 }, repository: { id: 2 } }), 400);
});
