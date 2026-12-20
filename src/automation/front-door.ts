import type { IncomingMessage, ServerResponse } from "node:http";
import { appName } from "../app-identity.ts";
import { head, htmlText, icon, pagePolicy } from "./admin-ui.ts";
import { mark } from "./console-art.ts";

export function signInPage(host: string, error = "", local = false) {
  return `${head("Sign in")}<style>
  body{max-width:none;padding:0;display:grid;min-height:100vh;min-height:100svh;grid-template-rows:auto 1fr auto}
  body:before{content:"";position:fixed;inset:0;pointer-events:none;background:radial-gradient(circle,var(--stroke) .8px,transparent 1px) center/19px 19px;mask-image:radial-gradient(ellipse at center,#000 10%,transparent 78%);opacity:.8}
  header,footer{padding:1.5rem var(--gutter);position:relative}
  footer{text-align:center;font-size:.84rem;color:var(--muted)}
  main{position:relative;margin:auto;padding:1rem;width:min(100%,29rem)}
  .box{text-align:center;padding:clamp(1.35rem,5vw,2.35rem);border-radius:18px;box-shadow:0 14px 40px #1829450b,0 2px 5px #18294505}
  h1{font-size:1.8rem;margin:.9rem 0 .55rem}
  .primary{margin:.7rem 0 1.4rem;width:100%;background:var(--ink);color:var(--paper);padding:.8rem;font-size:1rem}
  .primary svg{width:20px;height:20px}
  .instance{display:flex;align-items:center;justify-content:center;gap:.5rem;color:var(--muted);font-size:.9rem}
  details{text-align:left;font-size:.9rem;border-top:1px solid var(--line);padding-top:1.15rem}
  summary{color:var(--muted)}
  [role=alert]{padding:.75rem;border-radius:8px;font-size:.9rem}
  </style><header class="between"><b class="row">${icon("server")}Self-hosted</b>
  <a class="quiet-link" rel="noreferrer" href="https://github.com/hexybot/hexybot/blob/main/docs/gateway.md#github-sign-in-for-repository-administrators">${icon("book")}Setup guide</a></header>
  <main><div class="box"><img src="${mark}" width="84" height="84" alt="">
  <h1>Sign in to ${appName}</h1>
  <p class="instance">${icon("shield")}<bdi>${htmlText(host)}</bdi></p>
  ${error ? `<p class="bad" role="alert">${htmlText(error)}</p>` : ""}
  ${
    local
      ? `<p>Local operator access uses your browser’s password prompt.</p><a class="primary" href="/operator">Open console</a>
  <details><summary>Which credentials do I use?</summary><p>Enter <code>operator</code> and the dashboard password configured on this host.</p></details>`
      : `<p>Use a GitHub account with admin access to your repository.</p>
  <a class="primary" href="/operator/login">${icon("mark-github")}Sign in with GitHub</a>
  <details><summary>Having trouble signing in?</summary><p>Check that the GitHub App is installed for your repository and you have admin access. Allow cookies and finish sign-in in the same browser within five minutes.</p><p>If the problem continues, ask the host operator to check the callback URL.</p></details>`
  }
  </div></main><footer>${local ? "Local password access" : "GitHub sessions expire after 30 minutes"}</footer></html>`;
}

export function frontDoor(
  req: IncomingMessage,
  res: ServerResponse,
  access: false | "github" | "local" | "session",
) {
  if (req.method !== "GET") return false;
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  const path = req.url?.split("?", 1)[0];
  if (path === "/healthz") {
    res.writeHead(200, { ...headers, "Content-Type": "text/plain; charset=utf-8" }).end("ok\n");
    return true;
  }
  if (path !== "/" || !access) return false;
  if (access === "session") res.writeHead(303, { ...headers, Location: "/operator" }).end();
  else
    res
      .writeHead(200, {
        ...headers,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": pagePolicy,
        "Referrer-Policy": "no-referrer",
      })
      .end(signInPage(req.headers.host ?? "", "", "local" === access));
  return true;
}
