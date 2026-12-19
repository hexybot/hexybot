import { createServer } from "node:http";
import { Readable } from "node:stream";
import { relay, routes } from "../src/relay.ts";

routes(process.env);
createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
  try {
    if (req.url !== "/github" || req.method !== "POST") {
      res.writeHead(404).end();
      return;
    }
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      duplex: "half",
      headers: {
        "x-github-event": String(req.headers["x-github-event"] ?? ""),
        "x-hub-signature-256": String(req.headers["x-hub-signature-256"] ?? ""),
      },
      body: Readable.toWeb(req) as ReadableStream<Uint8Array>,
    };
    const result = await relay(new Request("http://localhost/github", init), process.env);
    const body = result.body ? await result.text() : undefined;
    res.writeHead(result.status, Object.fromEntries(result.headers)).end(body);
  } catch {
    res.writeHead(400).end();
  }
}).listen(8484, "0.0.0.0");
