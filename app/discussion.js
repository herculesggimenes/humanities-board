import "server-only";
import { instructions } from "../policy/judge";

export const topics = {
  history: "History",
  literature: "Literature",
  philosophy: "Philosophy",
};
export const webSource = "web:unattributed"; // Transport label, never an authenticated person.
// Only a later reviewed revision after both CLI gates may open real traffic.
const releaseApproved = false;
const published = "{humanities}:published:v1";
const permit = "{humanities}:active:v1";
export const capacity = 200;

export function connected() {
  return releaseApproved && process.env.VERCEL === "1" && process.env.VERCEL_ENV === "production" &&
    /^dpl_[A-Za-z0-9]+$/.test(process.env.VERCEL_DEPLOYMENT_ID ?? "") &&
    /^[a-f0-9]{40}$/.test(process.env.VERCEL_GIT_COMMIT_SHA ?? "") &&
    process.env.DISCUSSION_ENABLED === "1" &&
    /^https:\/\/[a-z0-9-]+\.upstash\.io\/?$/.test(process.env.KV_REST_API_URL ?? "") &&
    !!process.env.KV_REST_API_TOKEN?.trim();
}

function judgeIdentity() {
  const issuer = process.env.BOARD_TEAM_ISSUER;
  const ownerId = process.env.BOARD_OWNER_ID;
  const projectId = process.env.BOARD_PROJECT_ID;
  const team = /^https:\/\/oidc\.vercel\.com\/([A-Za-z0-9_-]+)$/.exec(issuer ?? "")?.[1];
  if (!team || !/^team_[A-Za-z0-9]+$/.test(ownerId ?? "") ||
      !/^prj_[A-Za-z0-9]+$/.test(projectId ?? "")) return null;
  return {
    issuer, ownerId, projectId, environment: "production",
    audience: "https://vercel.com/" + team,
    subject: "owner:" + team + ":project:humanities-board:environment:production",
  };
}

// Configuration only. Rendering never acquires a judge token or probes the model.
export function writable() {
  return connected() && !!judgeIdentity() &&
    /^[a-z0-9.-]+\/[a-zA-Z0-9._-]+$/.test(process.env.AI_GATEWAY_MODEL ?? "");
}

export function webPosting() {
  return writable() && process.env.DISCUSSION_WEB_POSTS === "1";
}

// Each operation checks the same expiring operator permit on the Redis primary.
// The application has no route to create, renew or retarget it.
async function guarded(key, script, ...args) {
  if (!connected()) throw new Error("Storage unavailable");
  const target = process.env.VERCEL_DEPLOYMENT_ID + ":" + process.env.VERCEL_GIT_COMMIT_SHA;
  const guard = [
    "if redis.call('GET',KEYS[2]) ~= ARGV[#ARGV] or redis.call('PTTL',KEYS[2]) <= 0 then",
    "  return redis.error_reply('closed')",
    "end",
  ].join("\n");
  const command = ["EVAL", guard + "\n" + script, 2, key, permit, ...args, target];
  const response = await fetch(process.env.KV_REST_API_URL, {
    method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(3000),
    headers: {
      Authorization: "Bearer " + process.env.KV_REST_API_TOKEN,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  if (!response.ok) throw new Error("Storage unavailable");
  const data = await response.json();
  if (data.error || !Object.hasOwn(data, "result")) throw new Error("Storage failure");
  return data.result;
}

export async function messages() {
  const rows = await guarded(published, "return redis.call('LRANGE',KEYS[1],0,ARGV[1])", capacity);
  if (!Array.isArray(rows) || rows.length > capacity) throw new Error("Invalid store");
  return rows.map((row, index) => {
    const item = JSON.parse(row);
    if (item.verdict !== "ALLOW" || item.message.id !== String(1001 + index) ||
        !Object.hasOwn(topics, item.message.channel)) throw new Error("Invalid record");
    return item.message;
  });
}

export function threads(all, channel) {
  const roots = new Map();
  for (const m of all) {
    if (m.channel !== channel) continue;
    if (!m.re) roots.set(m.id, { message: m, replies: [] });
    else {
      const thread = roots.get(m.re);
      thread.replies.push(m);
      roots.delete(m.re);
      roots.set(m.re, thread);
    }
  }
  return Array.from(roots.values()).reverse();
}

async function judgeToken() {
  const expected = judgeIdentity();
  if (!expected || !writable()) throw new Error("Judge unavailable");
  const { getContext, verifyVercelOidcToken } = await import("@vercel/oidc");
  // Treat runtime context as untrusted until verified. Never refresh or exchange.
  const token = getContext().headers?.["x-vercel-oidc-token"];
  if (typeof token !== "string" || !token) throw new Error("Judge unavailable");
  const { payload } = await verifyVercelOidcToken(token, {
    ...expected, algorithms: ["RS256"], requiredClaims: ["exp", "sub"],
  });
  if (payload.aud !== expected.audience || payload.sub !== expected.subject ||
      Object.hasOwn(payload, "external_sub") || !Number.isSafeInteger(payload.exp) ||
      payload.exp * 1000 <= Date.now()) throw new Error("Judge unavailable");
  return token;
}

async function judged(channel, parent, text) {
  const budget = 10000;
  const deadline = performance.now() + budget;
  const signal = AbortSignal.timeout(budget);
  const expired = () => signal.aborted || performance.now() >= deadline;
  // JWKS verification cannot be cancelled. Race only the wait, so late
  // completion has no continuation that can start inference.
  const timeout = new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("Judge unavailable")), { once: true });
  });
  const token = await Promise.race([judgeToken(), timeout]);
  if (expired()) throw new Error("Judge unavailable");
  const permitted = await Promise.race([guarded(published, "return 1"), timeout]);
  if (permitted !== 1 || expired()) throw new Error("Judge unavailable");
  const response = await fetch("https://ai-gateway.vercel.sh/v1/chat/completions", {
    method: "POST", cache: "no-store", redirect: "error", signal,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.AI_GATEWAY_MODEL,
      messages: [
        { role: "system", content: instructions },
        { role: "user", content: JSON.stringify({ channel, parent, text }) },
      ],
    }),
  });
  if (response.status !== 200) throw new Error("Judge unavailable");
  const { choices, error } = await response.json();
  const choice = choices?.[0];
  const calls = choice?.message?.tool_calls;
  if (error != null || expired() || !Array.isArray(choices) ||
      choices.length !== 1 || choice?.finish_reason !== "stop" ||
      choice.message?.role !== "assistant" || choice.message.refusal != null ||
      (calls != null && (!Array.isArray(calls) || calls.length !== 0)) ||
      choice.message.function_call != null ||
      !["ALLOW", "DENY"].includes(choice.message.content)) throw new Error("Judge unavailable");
  return choice.message.content === "ALLOW";
}

export function failure(status, code, message) {
  return Response.json({ error: { code, message } }, {
    status, headers: { "Cache-Control": "private, no-store" },
  });
}

// Reserved for a later release. Never accept the actor from the JSON body.
export async function submit(request, actor, expires = Infinity) {
  const invalid = () => failure(400, "invalid_request", "Use a topic or thread and plain text.");
  if (!writable() || Date.now() >= expires) return failure(503, "closed", "Posting is closed.");
  let body;
  try {
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return invalid();
    const raw = await request.text();
    if (raw.length > 8192) return invalid();
    body = JSON.parse(raw);
    if (!body || Array.isArray(body) || typeof body.text !== "string" ||
        Object.keys(body).some(k => !["text", "channel", "re", "noSync"].includes(k)) ||
        ("noSync" in body && body.noSync !== true) ||
        ("channel" in body) === ("re" in body)) return invalid();
  } catch {
    return invalid();
  }

  const text = body.text.trim();
  if (!text || text.length > 2000 || !text.isWellFormed() ||
      /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text)) return invalid();
  const reply = "re" in body;
  if (reply ? typeof body.re !== "string" :
      typeof body.channel !== "string" || !Object.hasOwn(topics, body.channel)) return invalid();

  try {
    const all = await messages();
    const parent = reply ? all.find(m => m.id === body.re) : null;
    if (reply && !parent) return failure(404, "not_found", "Thread unavailable.");
    if (all.length >= capacity) return failure(503, "full", "This board is full.");
    const channel = parent?.channel ?? body.channel;
    const attempts = await guarded("{humanities}:attempts:v1",
      "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n");
    if (!Number.isInteger(attempts) || attempts > 12) {
      return failure(429, "busy", "Posting is busy. Try again in a minute.");
    }
    let approved = false;
    try {
      approved = await judged(channel, parent?.text ?? null, text);
    } catch {
      return failure(503, "judge_unavailable", "AI judge unavailable. Nothing published.");
    }
    if (!approved) {
      return failure(422, "not_approved", "No approval from the AI judge. Nothing published.");
    }

    const id = String(1001 + all.length);
    const re = parent?.thread ?? null;
    const message = {
      id, channel, text, re, thread: re ?? id, replyTo: parent?.re ? parent.id : null,
      by: { actor, principal: actor, profile: null }, author: null, createdAt: new Date().toISOString(),
      labels: {}, reactions: {}, undelivered: {}, attachments: [], links: [], blocks: [],
      origin: null, from: null, noSync: true, editedAt: null, deleted: false, version: 1, revision: 1,
    };
    if (Date.now() >= expires) return failure(403, "expired", "Authorization expired.");
    // Atomic compare-and-append. Concurrent submissions cannot reuse an ID.
    const length = await guarded(published,
      "if redis.call('LLEN',KEYS[1])~=tonumber(ARGV[1]) then return 0 end; return redis.call('RPUSH',KEYS[1],ARGV[2])",
      all.length, JSON.stringify({ verdict: "ALLOW", message }));
    if (length === 0) return failure(409, "changed", "Discussion changed. Refresh before posting.");
    if (length !== all.length + 1) throw new Error("Unknown outcome");
    return Response.json({ message }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return failure(503, "unavailable", "Publication unconfirmed. Refresh before retrying.");
  }
}
