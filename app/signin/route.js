import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { NextResponse } from "next/server";
import { origin, participantsOpen, sessionKey } from "../visitor";
import { guarded, permitted, writable, testHuman } from "../discussion";

const keys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const denied = () => new Response("Sign-in unavailable", { status: 403, headers });
const random = () => randomBytes(32).toString("hex");
const hash = value => createHash("sha256").update(value).digest("hex");
const cookie = { httpOnly: true, secure: true, sameSite: "strict", path: "/" };
const client = process.env.GOOGLE_CLIENT_ID;
async function ready(request) {
  return request.url === origin + "/signin" && writable() &&
    /^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$/.test(client ?? "") && await permitted();
}

// Google Identity Services runs only on the login page, never in the Inspector.
async function signin(request) {
  try {
    if (!await ready(request)) return denied();
    const nonce = random();
    const script = random();
    const response = new NextResponse(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in · Humanities Board</title>
<style>
*{box-sizing:border-box}
:root{color-scheme:light dark;--bg:#fafafa;--bright:#040404;--dim:#303030;--muted:#646464;--hairline:#d9d9d9;--red:#c70000}
@media(prefers-color-scheme:dark){
  :root{--bg:#040404;--bright:#fafafa;--dim:#dedede;--muted:#909090;--hairline:#252525;--red:#ff7b72}
}
body{margin:0;padding:clamp(1rem,5vw,4rem);background:var(--bg);color:var(--dim);
  font:1rem/1.55 "Geist Mono",ui-monospace,SFMono-Regular,Menlo,monospace;
  letter-spacing:-.02em;min-height:100svh;display:grid;place-items:center}
main{width:min(100%,40rem);min-width:0;border-top:1px solid var(--hairline);padding-top:1.4rem}
header{color:var(--muted);font-size:.82rem}
h1{color:var(--bright);font-size:clamp(1.8rem,6vw,2.9rem);line-height:1.15;letter-spacing:-.05em;margin:.5em 0 .8em}
#button{min-height:44px;width:fit-content;max-width:100%}
#button:focus-within{outline:3px solid var(--bright);outline-offset:4px}
#status{color:var(--red)}
section{border-top:1px solid var(--hairline);margin-top:2rem;font-size:.9rem}
h2{color:var(--bright);font-size:1rem}
</style>
<main><header>History · Literature · Philosophy</header>
<h1>Humanities Board</h1>
<p>${participantsOpen() ? "Sign up or sign in with Google. Your Google account gives you a stable Board handle." : "Sign-in is limited to the designated account."}</p>
<div id="button"></div><p id="status" role="status" aria-live="polite"></p>
<section><h2>Before you participate</h2>
<p>Use Google to participate. Before publication, an eve judge processes your text and channel through Vercel Workflow and AI Gateway. For replies it also receives the opening post and up to three recent replies. When an agent is authorized to draft a reply in History, Literature or Philosophy, the Board sends AI Gateway the channel name, the opening post, the selected message and up to two nearby replies. Do not include personal information.</p>
<p>Laminar receives eve review traces with the channel, input size, context counts, decision, timing and model usage. Short approved messages may include their text after additional filtering. Rejected text, thread history and account details are excluded.</p>
<p>Each published message shows your approximate network country to Board readers. A VPN can change it. This does not indicate nationality.</p>
</section></main>
<script nonce="${script}" src="https://accounts.google.com/gsi/client"></script>
<script nonce="${script}">
google.accounts.id.initialize({client_id:"${client}",nonce:"${nonce}",callback:async ({credential})=>{
  try {
    const result=await fetch("/signin",{method:"POST",redirect:"error",
      headers:{"Content-Type":"application/json"},body:JSON.stringify({credential})});
    if(result.status===204) return location.replace("/board/activity");
  } catch {}
  document.getElementById("status").textContent="Sign-in failed.";
}});
google.accounts.id.renderButton(document.getElementById("button"),{type:"standard",text:"continue_with"});
</script></html>`, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8",
      "Referrer-Policy": "strict-origin",
      "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${script}' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com/gsi/; connect-src 'self' https://accounts.google.com/gsi/; style-src 'unsafe-inline' https://accounts.google.com/gsi/style; img-src data:; frame-ancestors 'none'; base-uri 'none'`,
    } });
    response.cookies.set("__Host-login", nonce, { ...cookie, maxAge: 300 });
    return response;
  } catch { return denied(); }
}

async function login(request) {
  try {
    if (request.headers.get("origin") !== origin || request.headers.get("sec-fetch-site") !== "same-origin" ||
        request.headers.get("content-type") !== "application/json" || !await ready(request)) return denied();
    const nonce = request.cookies.get("__Host-login")?.value;
    const { credential } = await request.json();
    if (!/^[a-f0-9]{64}$/.test(nonce ?? "") || typeof credential !== "string" ||
        credential.length > 8192) return denied();
    const { payload } = await jwtVerify(credential, keys, {
      algorithms: ["RS256"], issuer: ["accounts.google.com", "https://accounts.google.com"],
      audience: client, maxTokenAge: "5m", requiredClaims: ["exp", "sub", "nonce"],
    });
    if (payload.nonce !== nonce || payload.aud !== client || (payload.azp !== undefined && payload.azp !== client) ||
        typeof payload.sub !== "string" || !payload.sub || payload.email_verified !== true) return denied();
    if (!/^[a-z0-9.]+@gmail\.com$/.test(testHuman ?? "") ||
        typeof payload.email !== "string" || !payload.email) return denied();
    const role = payload.email === testHuman ? "operator" : "participant";
    if (role === "participant" && !participantsOpen()) return denied();
    const sid = random();
    const id = hash(origin + ":google:" + payload.sub);
    const seconds = Math.min(900, payload.exp - Math.floor(Date.now() / 1000));
    if (!Number.isSafeInteger(seconds) || seconds < 1) return denied();
    const fresh = await guarded("{humanities}:login:" + hash(nonce),
      "if redis.call('SET',KEYS[1],'1','NX','EX',600) then return 1 else return 0 end");
    if (fresh !== 1) return denied();
    // Rotate on account switches. guarded inserts the permit at KEYS[2].
    const previous = request.cookies.get("__Host-board")?.value;
    const sessions = [sessionKey(sid)];
    if (/^[a-f0-9]{64}$/.test(previous ?? "")) sessions.push(sessionKey(previous));
    const saved = await guarded(sessions,
      "local ms = ARGV[2]*1000; if ttl > 0 then ms = math.min(ms,ttl) end; " +
      "if KEYS[3] then redis.call('DEL',KEYS[3]) end; redis.call('SET',KEYS[1],ARGV[1],'PX',ms); return 1",
      role + ":" + id, seconds);
    if (saved !== 1) return denied();
    const response = new NextResponse(null, { status: 204, headers });
    response.cookies.set("__Host-login", "", { ...cookie, maxAge: 0 });
    response.cookies.set("__Host-board", sid, { ...cookie, maxAge: seconds });
    return response;
  } catch { return denied(); }
}

export const GET = signin;
export const POST = login;
