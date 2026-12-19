import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { multiGateway } from "../src/automation/multi-gateway.ts";

test("two organizations can operate independently with the public gateway", async () => {
  const { services } = parse(
    readFileSync(new URL("../deploy/gateways.compose.yml", import.meta.url), "utf8"),
  );
  const dir = mkdtempSync(join(tmpdir(), "hexy-self-hosting-"));
  const gateways: ReturnType<typeof multiGateway>[] = [];
  try {
    const instances = [];
    for (const [index, name] of ["alpha", "beta"].entries()) {
      const service = services[name];
      assert.equal(service.image, "hexybot-gateway");
      assert.deepEqual(service.command, ["gateway", "/config", "/data"]);
      assert.deepEqual(service.env_file, [`./${name}/gateway.env`]);
      assert.deepEqual(service.volumes, [`./${name}/policies:/config:ro`, `${name}-data:/data`]);
      assert.deepEqual(service.ports, [`127.0.0.1:${8484 + index}:8484`]);

      const installationId = 100 + index;
      const repoId = 700 + index;
      const prefix = `HEXYBOT_REPO_${name.toUpperCase()}__`;
      const config = join(dir, name, "policies");
      const data = join(dir, name, "data");
      const secret = name.repeat(10);
      mkdirSync(config, { recursive: true });
      writeFileSync(
        join(config, `${name}.json`),
        JSON.stringify({
          enabled: true,
          mode: "triage",
          repo: `${name}/repo`,
          repoId,
          installation: installationId,
          owners: [22],
          maxCalls: 2,
        }),
      );
      const gateway = multiGateway(
        config,
        data,
        {
          HEXYBOT_APP_ID: String(20 + index),
          HEXYBOT_PRIVATE_KEY: "fake",
          HEXYBOT_WEBHOOK_SECRET: secret,
          [`${prefix}HEXYBOT_STATE_SECRET`]: `state-${secret}`,
          [`${prefix}CMD_API_KEY`]: "fake",
        },
        async () => assert.fail("No external service is needed for this test"),
      );
      gateways.push(gateway);
      await new Promise<void>((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
      const address = gateway.server.address();
      assert.ok(address && typeof address !== "string");
      const origin = `http://127.0.0.1:${address.port}`;
      assert.equal(await (await fetch(`${origin}/healthz`)).text(), "ok\n");
      const queue = gateway.queues[0];
      assert.ok(queue);
      assert.equal(queue.p.tenant, `${installationId}/${repoId}`);
      instances.push({ installationId, repoId, origin, queue, secret });
    }

    const [alpha, beta] = instances;
    assert.ok(alpha && beta);
    async function suspend(origin: string, installation: number, secret: string) {
      const body = JSON.stringify({ installation: { id: installation }, action: "suspend" });
      const response = await fetch(`${origin}/github`, {
        method: "POST",
        headers: {
          "x-github-event": "installation",
          "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
        },
        body,
      });
      await response.arrayBuffer();
      return response.status;
    }
    assert.equal(await suspend(beta.origin, beta.installationId, alpha.secret), 400);
    assert.equal(await suspend(beta.origin, alpha.installationId, beta.secret), 400);
    assert.equal(await suspend(alpha.origin, alpha.repoId, alpha.secret), 400);
    assert.equal(alpha.queue.stopped(), false);
    assert.equal(await suspend(alpha.origin, alpha.installationId, alpha.secret), 202);
    assert.equal(alpha.queue.stopped(), true);
    assert.equal(beta.queue.stopped(), false);
  } finally {
    await Promise.all(gateways.map((gateway) => gateway.close()));
    rmSync(dir, { recursive: true, force: true });
  }
});
