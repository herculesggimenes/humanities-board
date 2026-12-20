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
  return "/* Humanities Board: fixed channels, country and review, modified Inspector 0.87.1 */\n" + source
    .replace(send, send + '.then(r=>{const note=r.headers.get("X-Board-Review");if(r.ok&&note)Xy(note);return r})')
    .replace(listing, `while(t!==void 0);return ${JSON.stringify(channels)}.map(path=>
      e.find(item=>item.path===path)??{path,lastIndex:0,messages:0,threads:0})}async function fC()`)
    .replace(create, "false&&" + create)
    .replace("className:`author`,...hQ,children:d}", "className:`author`,...hQ,children:[d," + badge + "]}")
    .replace("_=Object.entries(e.labels).filter(([t])=>", '_=Object.entries(e.labels).filter(([t])=>t!=="network-country"&&')
    .replace("function Fx(e,t,n=!1){return!!e&&",
      'function Fx(e,t,n=!1){return!!e&&e.labels?.["network-country"]===t.labels?.["network-country"]&&');
}
