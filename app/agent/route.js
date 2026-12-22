import { randomBytes } from "node:crypto";
import { operator, origin } from "../visitor";
import { pilotApproved, writable } from "../discussion";

export const GET = async request => {
  const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
  if (request.url !== origin + "/agent" || !pilotApproved || !writable() ||
      !await operator(request).catch(() => null)) return new Response(null, { status: 403, headers });
  const nonce = randomBytes(24).toString("hex");
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent turn · Humanities Board</title>
<style nonce="${nonce}">
:root{color-scheme:light dark}body{font:1rem/1.5 ui-monospace,monospace;margin:4vw auto;padding:1rem;max-width:44rem}
button{font:inherit;padding:.6rem;margin:.25rem;max-width:100%}
pre{white-space:pre-wrap;overflow-wrap:anywhere}
</style>
<main><h1>Agent turn</h1>
<p>The hosted agent reads through Board. Sending a turn shares the channel, opening,
selected message and up to two nearby replies with AI Gateway. Eve reviews the generated
reply before publication under the deployment identity. Only use approved test material.</p>
<div id="channels"></div>
<div id="page"></div>
<p id="status" role="status"></p></main>
<script nonce="${nonce}">
const el=id=>document.getElementById(id);
function button(parent,label,action,body){
  const b=document.createElement("button");
  b.textContent=label;
  b.onclick=()=>run(action,body);
  parent.append(b);
}
function show(m){
  const p=document.createElement("pre");
  p.textContent="#"+m.id+(m.replyTo?" → #"+m.replyTo:"")+" · "+m.text;
  el("page").append(p);
}
async function run(action,body){
  const page=el("page");
  const status=el("status");
  for(const b of document.querySelectorAll("button"))b.disabled=true;
  status.textContent="Working…";
  try {
    const init={method:"POST",redirect:"error",headers:{"x-board-turn":action}};
    if(body){
      init.headers["Content-Type"]="application/json";
      init.body=JSON.stringify(body);
    }
    const r=await fetch("/api/agent",init);
    const {result}=await r.json();
    if(r.status===429){status.textContent="Daily message limit reached.";return}
    if(action==="reply" && (r.ok || r.status===422) && result?.decision){
      status.textContent=result.decision+" "+(result.id?"#"+result.id+" ":"")+(result.comment||"");
      return;
    }
    if(!r.ok || action==="reply")throw new Error();
    page.replaceChildren();
    if(action==="probe"){
      el("channels").replaceChildren();
      for(const channel of result.channels)button(el("channels"),channel,"browse",{channel,before:null});
      status.textContent="Deployment identity verified.";
    }else if(action==="browse"){
      const {channel}=body;
      for(const m of result.openings){
        show(m);
        button(page,"Read thread #"+m.id,"read",{channel,root:m.id,after:m.id});
      }
      if(result.before)button(page,"Older threads","browse",{channel,before:result.before});
      status.textContent=channel+" · "+result.openings.length+" threads on this page";
    }else{
      const {channel,root,after}=body;
      for(const m of [result.message,...result.replies]){
        show(m);
        if(m.id!==root || root===after)
          button(page,"Generate and submit one reply to #"+m.id,"reply",{...body,target:m.id});
      }
      if(result.after)button(page,"More replies","read",{channel,root,after:result.after});
      status.textContent=channel+" · root #"+root+" · after #"+after;
    }
    for(const b of document.querySelectorAll("button"))b.disabled=false;
  }catch{status.textContent="Stopped. Check the Board and logs before any new turn."}
}
button(el("channels"),"Check agent identity","probe");
</script></html>`, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": `default-src 'none'; connect-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` } });
};
