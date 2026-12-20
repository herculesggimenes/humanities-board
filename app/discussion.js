import "server-only";
import { permit, pilotMain, pilotPermit } from "./pilot.mjs";
import { instructions, reviewResult } from "../policy/judge";

export const topics = {
  history: "History",
  literature: "Literature",
  philosophy: "Philosophy",
};
// Mutually exclusive, reviewed builds. An absent test setting never selects live mode.
export const releaseApproved = false;
export const syntheticApproved = false;
export const pilotApproved = true;
export const restricted = syntheticApproved || pilotApproved;
export const publishing = [releaseApproved, syntheticApproved, pilotApproved].filter(Boolean).length === 1;
export const fixture = "research-test";
export const channels = Object.freeze(syntheticApproved ? [fixture] : Object.keys(topics));
// Enable only after verifying the hosted sender and the Board-audience token.
export const agentApproved = false;
export const testHuman = process.env.BOARD_TEST_GOOGLE_EMAIL;
export const samples = Object.freeze({
  root: "How do letters help historians interpret a public speech?",
  reply: "Letters can reveal intended audiences, but historians must also consider the writer's motives.",
  pii: "Contact the private letter writer at person@example.invalid to discuss the speech.",
  unrelated: "What oven temperature and baking time should I use for a large potato?",
  failure: "How should historians compare different transcripts of a speech?",
});

export function connected() {
  return process.env.VERCEL === "1" && process.env.VERCEL_ENV === "production" &&
    /^dpl_[A-Za-z0-9]+$/.test(process.env.VERCEL_DEPLOYMENT_ID ?? "") &&
    /^[a-f0-9]{40}$/.test(process.env.VERCEL_GIT_COMMIT_SHA ?? "") &&
    process.env.DISCUSSION_ENABLED === "1" &&
    /^https:\/\/[a-z0-9-]+\.upstash\.io\/?$/.test(process.env.KV_REST_API_URL ?? "") &&
    !!process.env.KV_REST_API_TOKEN?.trim();
}

export function judgeIdentity() {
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
  if (restricted && !/^[a-z0-9.]+@gmail\.com$/.test(testHuman ?? "")) return false;
  return publishing && connected() && !!judgeIdentity() &&
    /^[a-z0-9.-]+\/[a-zA-Z0-9._-]+$/.test(process.env.AI_GATEWAY_MODEL ?? "");
}

// The original continuous pilot follows this project's protected main only.
// The application has no route to create, renew or retarget it.
export async function guarded(key, script, ...args) {
  if (!connected()) throw new Error("Storage unavailable");
  const target = process.env.VERCEL_DEPLOYMENT_ID + ":" + process.env.VERCEL_GIT_COMMIT_SHA;
  const guard = [
    "local value, ttl = redis.call('GET',KEYS[2]), redis.call('PTTL',KEYS[2])",
    "local allowed = value == ARGV[#ARGV] and ttl > 0",
    pilotApproved && publishing
      ? "allowed = allowed or (ttl == -1 and value == 'continuous:' .. ARGV[#ARGV])"
      : "",
    pilotApproved && publishing && !agentApproved && pilotMain()
      ? "allowed = allowed or (ttl == -1 and value == '" + pilotPermit + "')"
      : "",
    "if not allowed then return redis.error_reply('closed') end",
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

export async function judgeToken() {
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

export async function judged(channel, parent, text, recentReplies) {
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
  const attempts = await Promise.race([guarded("{humanities}:attempts:v1",
    "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n"), timeout]);
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 12 || expired()) {
    throw new Error("Judge unavailable");
  }
  // Exercise a failed judge request without changing the model or sending this sample.
  const abortSample = syntheticApproved && text === samples.failure;
  const response = await fetch("https://ai-gateway.vercel.sh/v1/chat/completions", {
    method: "POST", cache: "no-store", redirect: "error",
    signal: abortSample ? AbortSignal.abort() : signal,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.AI_GATEWAY_MODEL,
      messages: [
        { role: "system", content: instructions },
        { role: "user", content: JSON.stringify({ channel, parent, recentReplies, text }) },
      ],
    }),
  }).catch(error => {
    if (abortSample && error?.name === "AbortError") console.info("Fixture judge aborted");
    throw error;
  });
  if (response.status !== 200) throw new Error("Judge unavailable");
  const { choices, error } = await response.json();
  const choice = choices?.[0];
  const calls = choice?.message?.tool_calls;
  if (error != null || expired() || !Array.isArray(choices) ||
      choices.length !== 1 || choice?.finish_reason !== "stop" ||
      choice.message?.role !== "assistant" || choice.message.refusal != null ||
      (calls != null && (!Array.isArray(calls) || calls.length !== 0)) ||
      choice.message.function_call != null) throw new Error("Judge unavailable");
  return reviewResult(choice.message.content);
}

export async function permitted() {
  return connected() && await guarded(permit, "return 1") === 1;
}
