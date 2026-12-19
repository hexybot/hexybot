import { type decisions, inbox } from "./inbox.ts";
export const adminStyle = `
*{box-sizing:border-box}html{scroll-padding-top:1rem}body{font:16px/1.55 system-ui,sans-serif;background:#f4f7f6;color:#182f32;max-width:76rem;margin:auto;padding:0 clamp(1rem,4vw,3rem) 4rem}a{color:#136454;text-underline-offset:3px}a:hover{text-decoration-thickness:2px}
nav{display:flex;flex-wrap:wrap;align-items:center;gap:.45rem 1.25rem;border-bottom:1px solid #d4e1df;padding:1.15rem 0;margin-bottom:2rem}nav a{font-weight:600;text-decoration:none;padding:.35rem 0}nav a:hover,nav a[aria-current]{box-shadow:0 2px #14846e}nav b{margin-right:auto;font-size:1.2rem;letter-spacing:-.04em}nav b:before{content:"⬢";color:#12725d;margin-right:.5rem}
h1,h2,h3{line-height:1.2;letter-spacing:-.035em}h1{font-size:clamp(1.8rem,4vw,2.65rem);margin:.55rem 0 1rem}h2{margin:2rem 0 .85rem;font-size:1.38rem}h3{margin:.6rem 0}p{max-width:75ch}small,label{color:#4d6268}small{font-size:.9rem}label{display:block;font-weight:550;margin:.75rem 0}
button,.primary,input,select{border-radius:.55rem;padding:.65rem .9rem;font:inherit}button,.primary{border:0;background:#115d50;color:white;cursor:pointer;display:inline-block;text-decoration:none;font-weight:600;margin:.4rem .35rem .4rem 0}button:hover,.primary:hover{background:#103e37}input,select{display:block;width:100%;border:1px solid #a8bcb8;background:white;color:#173739;margin-top:.25rem}input:focus,select:focus,button:focus-visible,a:focus-visible{outline:3px solid #e0a93c;outline-offset:2px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr));gap:1rem}.box,.choice{display:block;background:white;padding:1.35rem;border:1px solid #d6e2df;border-radius:1rem;overflow-wrap:anywhere}.choice{color:inherit;text-decoration:none}.choice:hover,.choice[aria-current]{border-color:#147764;box-shadow:0 0 0 1px #147764;background:#f3fffb}.box h2:first-child{margin-top:0}.box p:last-child{margin-bottom:0}.choice b,.metric{display:block;font-size:1.2rem;letter-spacing:-.025em}.metric{font-size:1.7rem}.tag{display:inline-block;color:#116552;background:#ddf4eb;padding:.2rem .65rem;border-radius:1rem;font-size:.85rem;font-weight:600}.warn{background:#fff1d6;color:#774914}
pre{overflow:auto;background:#172f35;color:#edfff9;padding:1rem;border-radius:.65rem;line-height:1.6}code{font-size:.92em}summary{cursor:pointer;font-weight:600}table{width:100%;border-collapse:collapse;background:white}td,th{text-align:left;padding:.85rem;border-bottom:1px solid #e1eae7}th{color:#4c6265;background:#e7efec;font-size:.9rem}meter{accent-color:#147764;max-width:100%;width:14rem}li{margin-bottom:.65rem}.scroll{overflow:auto;border-radius:.7rem}section{margin:1.25rem 0}details{overflow-wrap:anywhere}
`;
export function adminNav(local: boolean, connections: boolean, models = true, root = "/operator") {
  const switcher = root === "/operator" ? "" : '<a href="/operator">Switch repository</a>';
  const overview = `<a href="${root}"${connections ? "" : ' aria-current="page"'}>${local ? "Setup" : "Overview"}</a>`;
  const sections = local
    ? ""
    : `<a href="${root}#inbox">Inbox</a><a href="${root}#configuration">Configuration</a><a href="${root}#usage">Usage</a><a href="${root}#jobs">Jobs</a>`;
  const links = models
    ? `<a href="${root}/codex"${connections ? ' aria-current="page"' : ""}>Models</a><a href="${root}/codex#proxies">Proxies</a>`
    : "";
  return `<nav aria-label="Administration"><b>HexyBot</b>${switcher}${overview}${sections}${links}</nav>`;
}

export function repositoryList(
  list: { repoId: number; repo: string; enabled?: boolean }[],
  missing?: { repoId: number; repo: string; installation: number }[],
  waiting: ReturnType<typeof decisions> = [],
) {
  const cards = list
    .map(
      ({ repoId, repo, enabled }) =>
        `<a class="choice" href="/operator/r/${repoId}"><b>${repo}</b>${enabled === false ? '<span class="tag warn">Policy disabled</span> ' : ""}Open dashboard →</a>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
 <title>Repositories · HexyBot</title><style>${adminStyle}</style>
 <nav><b>HexyBot</b><form method="post" action="/operator/logout"><button>Sign out of GitHub session</button></form></nav>
 <h1>Repositories</h1><p>Choose a repository to manage. Only repositories where you have GitHub admin access appear here.</p>
 <main class="cards">${cards || "No accessible repositories found."}</main>
 ${inbox(waiting)}
 <h2>Gateway onboarding</h2>
 <p>Check your App installations for repositories without a gateway policy. Repositories using Actions alone can stay off the gateway.</p>
 <a class="primary" href="/operator?discover=1">${missing ? "Recheck" : "Find unconfigured repositories"}</a>
 ${missing ? `<h3>${missing.length} without a gateway policy</h3><p>Only active repositories you administer in installations with a dashboard you can access are included.</p><div class="cards">${missing.map((item) => `<div class="box"><b>${item.repo}</b><p>Repository ID ${item.repoId} · Installation ID ${item.installation}</p>From the trusted checkout, run<pre>npm run setup -- ${item.repo}</pre>Choose App gateway. Ask the host operator to review and install the downloaded policy.</div>`).join("")}</div>` : ""}</html>`;
}
