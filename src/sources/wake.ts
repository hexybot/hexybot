import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { limit, record, secret } from "../connectors/http.ts";
import { requireValue as ok } from "../github/rest.ts";

// Webhooks only wake the reader. No fields from a delivery become work.
export function wake(
  kind: string,
  body: Buffer,
  headers: IncomingHttpHeaders,
  env: NodeJS.ProcessEnv,
  now = Date.now(),
) {
  ok(body.length <= limit && ["linear", "itsaplan", "qa"].includes(kind));
  const key = secret(env, `HEXYBOT_${kind.toUpperCase()}_SIGNING`);
  ok(key.length >= 32);
  const linear = kind === "linear";
  const header =
    headers[
      linear
        ? "linear-signature"
        : kind === "itsaplan"
          ? "x-itsaplan-signature"
          : "x-hexybot-signature"
    ];
  ok(typeof header === "string");
  const mac = createHmac("sha256", key);
  let signature = header;
  if (!linear) {
    const match = /^t=(\d{10}),v1=([a-f0-9]{64})$/.exec(header);
    ok(match?.[2] && Math.abs(now - Number(match[1]) * 1000) <= 60000);
    mac.update(`${match[1]}.`);
    signature = match[2];
  }
  ok(
    /^[a-f0-9]{64}$/.test(signature) &&
      timingSafeEqual(mac.update(body).digest(), Buffer.from(signature, "hex")),
  );
  if (linear) {
    const stamp = record(JSON.parse(body.toString("utf8"))).webhookTimestamp;
    ok(typeof stamp === "number" && Math.abs(now - stamp) <= 60000);
  }
  return signature;
}
