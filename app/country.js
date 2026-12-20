import "server-only";
import { createHash } from "node:crypto";

// ISO 3166-1 alpha-2 only. No IP lookup, subdivision, nationality or actor state.
const countries = new Set((
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT " +
  "JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN " +
  "MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT " +
  "PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL " +
  "TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" "));

export function countryCode(value) {
  return countries.has(value) ? value : "unknown";
}

// Modified presentation of @vercel/board 0.87.1 dist/inspect/app.js (Apache-2.0).
// Bind to the exact shipped bundle. Keep actor names and API message text intact.
export function flagInspector(source, channels) {
  if (createHash("sha256").update(source).digest("hex") !==
      "b11c5210483f7926d1d88265d25f46a74e719367d7ee112728e37f1bd574127f") {
    throw new Error("Inspector version mismatch");
  }
  source = discussionOnly(source);
  const badge = `(() => {
    if (!e.by.actor.startsWith("humanities:google:")) return null;
    const code = e.labels["network-country"];
    const known = typeof code === "string" && /^[A-Z]{2}$/.test(code);
    const title = "Approximate network country (not nationality): " + (known ? code : "unknown");
    return Z.jsx("span", {role:"img", title, "aria-label":title,
      style:{marginInlineStart:"0.3em",fontSize:"0.85em"},
      children:known ? String.fromCodePoint(127397 + code.charCodeAt(0), 127397 + code.charCodeAt(1)) : "?"}, "country");
  })()`;
  // Board normally lists a path only after its first post. Show the approved
  // empty paths before then, without issuing a create request or a seed post.
  const listing = "while(t!==void 0);return e}async function fC()";
  const create = 'e.path===``&&/* @__PURE__ */ (0,Z.jsx)(`button`,{className:`tool`,title:`New channel`';
  if (!source.includes(listing) || !source.includes(create)) throw new Error("Inspector channel mismatch");
  // In this pinned Inspector, Xy displays a private six-second toast.
  const send = "fetch(e,{...t,headers:n})";
  if (!source.includes(send)) throw new Error("Inspector transport mismatch");
  return "/* Humanities Board: discussion only, sign out, fixed channels, country and review, modified Inspector 0.87.1 */\n" + source
    .replace(send, send + '.then(r=>{const note=r.headers.get("X-Board-Review");if(r.ok&&note)Xy(note);return r})')
    .replace(listing, `while(t!==void 0);return ${JSON.stringify(channels)}.map(path=>
      e.find(item=>item.path===path)??{path,lastIndex:0,messages:0,threads:0})}async function fC()`)
    .replace(create, "false&&" + create)
    .replace("className:`author`,...hQ,children:d}", "className:`author`,...hQ,children:[d," + badge + "]}")
    .replace("_=Object.entries(e.labels).filter(([t])=>", '_=Object.entries(e.labels).filter(([t])=>t!=="network-country"&&')
    .replace("function Fx(e,t,n=!1){return!!e&&",
      'function Fx(e,t,n=!1){return!!e&&e.labels?.["network-country"]===t.labels?.["network-country"]&&');
}

// The hash above pins these edits to 0.87.1. Remove unavailable views from
// navigation and startup, rather than exposing admin APIs or inventing data.
function discussionOnly(source) {
  const replace = (from, to) => {
    if (!source.includes(from)) throw new Error("Inspector presentation mismatch");
    source = source.replace(from, () => to);
  };
  const between = (from, until, to) => {
    const a = source.indexOf(from);
    const b = source.indexOf(until, a + from.length);
    if (a < 0 || b < 0) throw new Error("Inspector navigation mismatch");
    replace(source.slice(a, b), to);
  };
  replace('async function ew(){', 'async function ew(){return;');
  replace('let Yw=!0,Xw=', 'let Yw=!1,Xw=');
  replace('async function mT(e=aC.everySchedule){', 'async function mT(e=aC.everySchedule){return;');
  between(',aT(),mT(),eT(),Iw({state:`open`', '}let mC=null;', '');
  between('{key:`view:inbox`', '{key:`view:activity`', '');
  between(',{key:`view:tasks`', '],c0=', '');
  between('(0,Z.jsxs)(sX,{to:fX(n)', '(0,Z.jsxs)(sX,{to:`/activity`', '');
  between('(0,Z.jsxs)(sX,{to:`/tasks`,className:`item view`', 'l.map(S)', '');
  between('(0,Z.jsxs)(sX,{to:`/settings/access`', '(0,Z.jsx)(s2,{me:e.me})', '');
  replace('let r=t.find(e=>e.path===n);if(r)return{view:`page`',
    'if(n==="/"||["inbox","tasks","settings"].includes(n.split("/")[1]))return{view:"activity"};let r=t.find(e=>e.path===n);if(r)return{view:`page`');
  replace('onTyping:()=>IC(t)', 'onTyping:()=>{}');
  replace('!v&&/* @__PURE__ */ (0,Z.jsx)(wQ,{title:`Send later`',
    'false&&/* @__PURE__ */ (0,Z.jsx)(wQ,{title:`Send later`');
  between('(0,Z.jsx)(_Q,{onClick:()=>c(!0),children:`Labels…`}',
    'e.text&&/* @__PURE__ */ (0,Z.jsx)(_Q,{onClick:()=>void A$(e.text', '');
  // Inspector forbids form submission in its CSP. Use same-origin fetch.
  replace('function s2({me:e}){', `function s2({me:e}){
    return (0,Z.jsx)("button",{type:"button",className:"item settings",style:{color:"var(--bright)",minHeight:44},children:"Sign out",
      onClick:async event=>{
        const button=event.currentTarget;
        button.disabled=true;
        try {
          const response=await fetch("/signout",{method:"POST",redirect:"error",
            headers:{"x-inspect-token":"page"}});
          if(response.status===204){location.replace("/signin");return}
        } catch {}
        button.disabled=false;
        Xy("Sign out failed. Please try again.");
      }});
  `);
  return source;
}
