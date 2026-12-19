import type { IncomingMessage, ServerResponse } from "node:http";
import { adminStyle } from "./admin-ui.ts";

export function frontDoor(req: IncomingMessage, res: ServerResponse, signIn: boolean) {
  if (req.method !== "GET") return false;
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  const path = req.url?.split("?", 1)[0];
  if (path === "/healthz") {
    res.writeHead(200, { ...headers, "Content-Type": "text/plain; charset=utf-8" }).end("ok\n");
    return true;
  }
  if (path !== "/" || !signIn) return false;
  res
    .writeHead(200, {
      ...headers,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    })
    .end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>HexyBot</title><style>${adminStyle}</style>
<main><h1>HexyBot</h1><p>Manage repository reviews and verified drafts.</p>
<a class="primary" href="/operator/login">Sign in with GitHub</a></main></html>`);
  return true;
}
