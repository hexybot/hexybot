// Shared by the local setup tool and the self-contained gateway pages.
export const adminStyle = `
:root{
 color-scheme:light dark;
 --paper:#fff;--bg:#f7f9fb;--quiet:#f0f3f7;--line:#dce2e9;--stroke:#bcc7d4;
 --ink:#111c32;--muted:#546277;--accent:#006854;--tint:#ddf5ed;--solid:#076650;
 --warn:#885006;--amber:#fff2ce;--red:#aa2d34;--rose:#ffebec;--focus:#2172cf;
 --shadow:0 2px 4px #11203b06;--gutter:clamp(1rem,3vw,2.5rem)
}
@media(prefers-color-scheme:dark){:root{
 --paper:#151e2c;--bg:#0e1622;--quiet:#202c3e;--line:#2b394c;--stroke:#445670;
 --ink:#f0f5fa;--muted:#b0bfd2;--accent:#82e6cb;--tint:#143c37;--solid:#087458;
 --warn:#ffcf79;--amber:#46361f;--red:#ffabad;--rose:#492931;--focus:#75beff
}}
*{box-sizing:border-box}
[hidden]{display:none!important}
html{scroll-padding-top:1rem}
body{margin:auto;max-width:80rem;padding:0 var(--gutter) 4rem;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
h1,h2,h3,p{margin:0 0 .85rem}
h1,h2,h3,.metric,.brand{line-height:1.2;letter-spacing:-.035em;font-weight:650;text-wrap:pretty}
h1{font-size:clamp(1.6rem,3vw,2rem)}
h2{margin-top:1.8rem;font-size:1.23rem}
h3{margin-top:1.3rem;font-size:1.05rem}
h2:first-child,h3:first-child{margin-top:0}
small,.muted,p,label{color:var(--muted)}
small{font-size:.85rem}
p{max-width:74ch}
p:last-child{margin-bottom:0}
a{color:var(--accent);text-underline-offset:3px}
a:hover{text-decoration-thickness:2px}
svg{flex:none;vertical-align:-.15em}
a,button,input,select,summary{touch-action:manipulation}
:focus-visible{outline:3px solid var(--focus);outline-offset:3px}
label{display:block;margin:.75rem 0;font-weight:550}
input,select,button,.primary,.secondary{appearance:auto;font:inherit;border-radius:8px;padding:.55rem .85rem;min-height:40px;max-width:100%}
input,select{display:block;background:var(--paper);color:inherit;width:100%;margin-top:.28rem;border:1px solid var(--stroke)}
button,.primary,.secondary{display:inline-flex;align-items:center;justify-content:center;gap:.5rem;cursor:pointer;font-size:.9rem;font-weight:600;text-decoration:none;border:1px solid transparent;margin:.3rem .35rem .3rem 0;background:var(--solid);color:white}
.secondary,button+button{color:var(--ink);border-color:var(--line);background:var(--paper)}
button.danger{background:var(--rose);color:var(--red);border-color:currentColor}
button:hover,.primary:hover,.secondary:hover{filter:brightness(.91)}
summary{cursor:pointer;font-weight:600}
details{min-width:0}
details[open]>summary{margin-bottom:.9rem}
section{margin:1.3rem 0}
pre,code{font: .9em/1.55 ui-monospace,SFMono-Regular,Consolas,monospace}
pre{overflow:auto;background:#111d30;color:#e7f8f2;padding:1rem;border-radius:8px}
li{margin-bottom:.55rem}
.scroll,.box,.choice,.sheet{background:var(--paper);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow);min-width:0}
.scroll{overflow:auto}
table{border-collapse:collapse;width:100%;font-size:.9rem}
th,td{padding:.8rem 1rem;text-align:left;border-bottom:1px solid var(--line);overflow-wrap:normal}
th{background:var(--quiet);font-weight:600;color:var(--muted);font-size:.82rem;white-space:nowrap}
tbody tr:last-child td{border:0}
td code{overflow-wrap:anywhere}
input[type=checkbox],input[type=radio]{min-height:0;padding:0}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr));gap:1rem}
.box,.choice{display:block;padding:clamp(1rem,2vw,1.4rem)}
.choice{color:inherit;text-decoration:none}
.choice:hover,.choice[aria-current],.choice:has(:checked){border-color:var(--accent);box-shadow:0 0 0 1px var(--accent);background:var(--tint)}
.choice b,.metric{display:block;font-size:1.07rem;margin-bottom:.25rem}
.metric{font-size:1.7rem;margin:.5rem 0}
.tag,.count{max-width:100%;display:inline-flex;align-items:center;gap:.4rem;vertical-align:middle;font-size:.8rem;font-weight:600;line-height:1.4;padding:.22rem .58rem;border-radius:1rem;background:var(--tint);color:var(--accent)}
.warn{color:var(--warn);background:var(--amber)}
.bad{color:var(--red);background:var(--rose)}
.neutral,.count{color:var(--muted);background:var(--quiet)}
.count{padding:.12rem .5rem}
.dot:before{content:"";width:.46rem;height:.46rem;border-radius:50%;background:currentColor}
.row,.between,.top,.brand,.nav a,.tools,.quiet-link{display:flex;gap:.6rem;align-items:center;flex-wrap:wrap}
.between{justify-content:space-between}
.between>h1,.between>h2,.row>h1{margin:0}
.top{background:var(--paper);padding:.8rem var(--gutter);border-bottom:1px solid var(--line);margin:0 calc(-1 * var(--gutter)) 2rem;gap:1.25rem}
.brand{font-size:1.22rem;font-weight:720;color:var(--ink);text-decoration:none;margin-right:auto;flex-wrap:nowrap}
.brand img{width:34px;height:34px}
.quiet-link,.top button{color:var(--muted);font-weight:550;font-size:.88rem;background:none;padding:.5rem 0;margin:0;border:0;text-decoration:none;gap:.4rem}
.quiet-link:hover,.top button:hover{color:var(--accent);text-decoration:underline}
.skip{position:absolute;left:-100vw}
.skip:focus{left:1rem;top:1rem;z-index:2;background:var(--paper);padding:1rem}
.layout{display:grid;grid-template-columns:13rem minmax(0,1fr);gap:var(--gutter)}
.nav-toggle{display:none}
.nav{display:flex;flex-direction:column;gap:.2rem;position:sticky;top:1rem;align-self:start;max-height:calc(100vh - 2rem);overflow:auto;padding:4px}
.nav a{flex-wrap:nowrap;padding:.65rem .75rem;gap:.7rem;color:var(--muted);text-decoration:none;border-radius:8px;font-size:.92rem;font-weight:550}
.nav .count{margin-left:auto}
.nav a:hover{background:var(--quiet);color:var(--ink)}
.nav a[aria-current]{color:var(--accent);background:var(--tint);font-weight:650}
.nav small,.eyebrow{font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;font-weight:650;color:var(--muted)}
.nav small{margin:1.3rem .75rem .4rem}
.nav small:first-child{margin-top:.3rem}
.nav .switch{border:1px solid var(--line);background:var(--paper)}
main,.layout>*,.row>*,.between>*,.cards>*{min-width:0}
.view:focus{outline:none}
.view{margin:1.6rem 0 0}
.view>h2:first-child{font-size:1.4rem}
.group{margin:1.2rem 0}
.sheet{overflow:clip}
.item{display:flex;align-items:center;gap:.8rem;padding:1rem 1.2rem;text-decoration:none;color:inherit}
.item+.item,.job+.job,.fact+.fact{border-top:1px solid var(--line)}
.task:first-letter{text-transform:uppercase}
.recent time{color:var(--muted);font-size:.84rem;width:11rem;text-align:right}
.item:hover,.job>summary:hover{background:var(--bg)}
.item>b{margin-right:auto;min-width:0}
.item.repository b,.recent b{flex:1}
.item>svg,.job svg{color:var(--muted)}
.empty{color:var(--muted);text-align:center;padding:2rem 1rem;margin:0 auto;max-width:none}
.tools{margin:.85rem 0}
.tools input,.tools select{margin:0}
.tools select{width:auto}
.search{position:relative;flex:1;min-width:min(100%,14rem);margin:0;font-weight:400}
.search svg{position:absolute;left:.85rem;top:calc(50% - 8px);pointer-events:none}
.search input{padding-left:2.35rem}
.job>summary{list-style:none;display:grid;grid-template-columns:auto minmax(6rem,1fr) auto 11rem auto;gap:.8rem;align-items:center;padding:.95rem 1.15rem;font-weight:550}
.job>summary::-webkit-details-marker{display:none}
.job[open]>summary{margin:0;background:var(--quiet)}
.job[open]>summary>svg:last-child{transform:rotate(90deg)}
.job time{text-align:right;font-size:.84rem;font-weight:400;color:var(--muted)}
.activity{display:inline-flex;align-items:center;gap:3px;color:var(--accent)}
.job .activity svg{color:inherit}
@media(prefers-reduced-motion:no-preference){
 .activity img{animation:flight 1.3s ease-in-out 2}
 .activity.build svg{animation:stack-in .8s ease-out 3}
 .activity.check svg,.activity.branch svg{animation:inspect 1.3s ease-in-out 2}
 .activity.deliver img{animation:depart 1.5s ease-in-out}
 @keyframes flight{50%{transform:translateY(-3px) rotate(-11deg)}}
 @keyframes stack-in{0%{transform:translateY(-4px)}60%{transform:translateY(1px)}}
 @keyframes inspect{50%{transform:translate(3px,-2px) rotate(15deg)}}
 @keyframes depart{45%{transform:translate(5px,-4px) rotate(14deg)}}
}
.job-body{padding:1rem 1.3rem}
.job-body p{margin-bottom:.55rem}
.job-body form{margin:.5rem 0}
.failure{color:var(--red);padding:.2rem 1rem .8rem}
.fact{display:flex;justify-content:space-between;gap:1rem;padding:.7rem 0}
.fact dt{color:var(--muted)}
.fact dd{margin:0;text-align:right;font-weight:550}
.bars{display:flex;gap:.6rem;align-items:end;margin:1rem 0 0;text-align:center;font-size:.82rem}
.bars>div{flex:1;min-width:0}
.bar{border-radius:5px 5px 0 0;background:var(--solid);min-height:2px;margin:.25rem auto;width:75%;max-width:3.5rem}
.bar.zero{background:var(--stroke)}
.connections{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr));gap:1rem}
.connections article{display:flex;flex-direction:column;align-items:start}
.connections form{margin-top:auto;width:100%}
.connections h2{margin:.3rem 0 .6rem}
.connections .tag{margin-bottom:.7rem}
.connections strong{font:700 1.4rem monospace;letter-spacing:.08em}
.settings details{margin:1rem 0;padding:1rem;border:1px solid var(--line);border-radius:10px;background:var(--paper)}
.settings details a{display:inline-block;margin-right:.7rem}
@media(max-width:860px){
 .layout{display:block}
 .nav-toggle{display:inline-flex;margin:0 0 .8rem}
 .nav-toggle[aria-expanded="false"]:not([hidden])+.nav{display:none}
 .nav-toggle:not([hidden])+.nav{margin-top:0}
 .nav{position:static;flex-direction:row;flex-wrap:wrap;max-height:none;margin:-1rem -.25rem 1rem;gap:.1rem}
 .nav small{display:none}
 .nav a{padding:.55rem .6rem;font-size:.86rem;gap:.4rem}
 .top{gap:.85rem;margin-bottom:1.5rem}
}
@media(max-width:620px){
 input,select{font-size:1rem}
 .top .descriptor,.nav a svg{display:none}
 .job>summary{grid-template-columns:minmax(0,1fr) auto auto;gap:.35rem .6rem;padding:.8rem}
 .job>summary>svg:first-child,.job .activity svg{display:none}
 .job>summary:has(.activity){grid-template-columns:auto minmax(0,1fr) auto auto}
 .job:has(.activity) time{grid-column:1/-1}
 .job time{grid-row:2;grid-column:1/4;text-align:left}
 .item{padding:.85rem;gap:.55rem;flex-wrap:wrap}
 .metrics{gap:.5rem}
 .metrics .choice{display:grid;grid-template-columns:1fr auto;align-items:center;padding:.75rem 1rem;gap:.25rem}
 .metrics .metric{font-size:1.15rem;margin:0}
 .metrics small{grid-column:1 / -1}
 .item.repository b{min-width:calc(100% - 2rem)}
 .repository small{order:2;width:100%}
 .recent time{width:100%;text-align:left;order:1}
 .recent svg:first-child{display:none}
 .item>b{flex:1;min-width:5rem}
 .top .brand{font-size:1.08rem;gap:.3rem}
 .fact{font-size:.9rem}
 .bars{gap:.25rem;font-size:.75rem}
 .bar{width:90%}
 .tools select{width:100%}
}
`;
