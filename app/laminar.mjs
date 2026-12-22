import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { guardedWithin } from "./review-access.mjs";
const endpoint = "https://api.lmnr.ai/v1/traces";

// A single-use correlation value, never the Workflow session handle.
export function reviewRef(id) {
  return createHash("sha256").update("board-review:" + id).digest("hex").slice(0, 32);
}

export function field(key, value) {
  return { key, value: { stringValue: typeof value === "string" ? value : JSON.stringify(value) } };
}

// KEYS[2] is the existing Board permit. The first half starts a fixed
// 90-second window. Neither duplicate delivery nor a claim renews it.
const claim = `
if redis.call('EXISTS', KEYS[3]) == 1 then return 0 end
local fresh = redis.call('EXISTS', KEYS[1]) == 0
redis.call('HSETNX', KEYS[1], ARGV[1], ARGV[2])
if fresh then redis.call('EXPIRE', KEYS[1], 90) end
local halves = redis.call('HMGET', KEYS[1], 'T', 'R')
if not halves[1] or not halves[2] then return 1 end
redis.call('SET', KEYS[3], ARGV[3], 'EX', 5)
return halves
`;

// Only the current claimant can finalize delivery. A failed export releases
// the lease and keeps both encrypted halves available for redelivery.
const settle = `
if redis.call('GET', KEYS[3]) ~= ARGV[1] then return 0 end
if ARGV[2] == 'ack' then
  redis.call('SET', KEYS[3], 'done', 'EX', 90)
  redis.call('DEL', KEYS[1])
else
  if ARGV[2] == 'T' or ARGV[2] == 'R' then
    redis.call('HDEL', KEYS[1], ARGV[2])
  end
  redis.call('DEL', KEYS[3])
end
return 1
`;

function unseal(key, side, data) {
  const bytes = Buffer.from(data, "base64");
  const open = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  open.setAAD(Buffer.from(side));
  open.setAuthTag(bytes.subarray(-16));
  return JSON.parse(Buffer.concat([open.update(bytes.subarray(12, -16)), open.final()]).toString());
}

// Only encrypted projections enter Redis. Never export the session reference.
export async function joinTurn(ref, side, value) {
  try {
    const scope = process.env.VERCEL_DEPLOYMENT_ID + ":" + ref;
    const digest = purpose => createHash("sha256").update(purpose + scope).digest();
    const key = digest("eve-buffer:");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(side));
    const sealed = Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]);
    const buffer = "{humanities}:eve:v2:" + digest("eve-key:").toString("hex");
    const keys = [buffer, buffer + ":lease"];
    const owner = randomBytes(16).toString("hex");
    const halves = await guardedWithin(600, keys, claim, side, sealed.toString("base64"), owner);
    if (halves === 0) return true;
    if (halves === 1) {
      console.info(side === "T" ? "Eve trace pending review" : "Eve trace pending turn");
      return true;
    }
    // On authentication failure discard only the corrupt half, so a
    // redelivery can replace it without losing the other side.
    let disposition = "T";
    try {
      const turn = unseal(key, "T", halves[0]);
      disposition = "R";
      const review = unseal(key, "R", halves[1]);
      disposition = "release";
      for (const attr of turn.attributes) {
        if (attr.key === "lmnr.span.input") attr.value = field(attr.key, review.input).value;
        if (attr.key === "lmnr.span.output") {
          const output = JSON.parse(attr.value.stringValue);
          attr.value = field(attr.key, { ...output, ...review.output }).value;
        }
      }
      if (await deliver([turn])) disposition = "ack";
    } finally {
      const settled = await guardedWithin(600, keys, settle, owner, disposition);
      if (settled !== 1) throw new Error("Eve trace lease expired");
    }
    if (disposition === "ack") console.info("Eve trace acknowledged");
    return disposition === "ack";
  } catch {
    console.warn("Eve turn correlation unavailable");
    return false;
  }
}

export async function deliver(spans) {
  try {
    const key = process.env.LMNR_PROJECT_API_KEY?.trim();
    if (!key) { console.warn("Laminar key unavailable"); return false; }
    const response = await fetch(endpoint, {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(1300),
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ resourceSpans: [{
        resource: { attributes: [{ key: "service.name", value: { stringValue: "humanities-board" } }] },
        scopeSpans: [{ scope: { name: "humanities-board" }, spans }],
      }] }),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      console.warn("Laminar HTTP refusal", response.status);
      return false;
    }
    const body = await response.text();
    if (body.trim() && response.headers.get("content-type")?.includes("application/json")) {
      const ack = JSON.parse(body);
      const partial = ack?.partialSuccess ?? ack?.partial_success;
      if (ack?.error || (partial && (Number(partial.rejectedSpans ?? partial.rejected_spans ?? 0) !== 0 ||
          partial.errorMessage || partial.error_message))) {
        console.warn("Laminar partial acknowledgment");
        return false;
      }
    }
    return true;
  } catch {
    console.warn("Laminar transport or acknowledgment unavailable");
    return false;
  }
}
