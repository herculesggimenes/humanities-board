import { after } from "next/server";
import { joinTurn, reviewRef } from "./laminar.mjs";
import "server-only";
import { randomBytes } from "node:crypto";
import { Client } from "eve/client";
import { permit } from "./pilot.mjs";
import {
  guarded, connected, judgeIdentity, reviewKey, publishing, restricted, syntheticApproved, testHuman,
} from "./review-access.mjs";
import { reviewResult } from "../policy/judge";
import { decodeJwt } from "jose";

export {
  guarded, connected, judgeIdentity, publishing, restricted, syntheticApproved, testHuman,
  releaseApproved, pilotApproved,
} from "./review-access.mjs";

export const topics = {
  history: "History",
  literature: "Literature",
  philosophy: "Philosophy",
};
export const fixture = "research-test";
export const channels = Object.freeze(syntheticApproved ? [fixture] : Object.keys(topics));
export const samples = Object.freeze({
  root: "How do letters help historians interpret a public speech?",
  reply: "Letters can reveal intended audiences, but historians must also consider the writer's motives.",
  pii: "Contact the private letter writer at person@example.invalid to discuss the speech.",
  unrelated: "What oven temperature and baking time should I use for a large potato?",
  failure: "How should historians compare different transcripts of a speech?",
});

// Configuration only. Rendering never acquires a judge token or probes the model.
export function writable() {
  if (restricted && !/^[a-z0-9.]+@gmail\.com$/.test(testHuman ?? "")) return false;
  return publishing && connected() && !!judgeIdentity() &&
    /^[a-z0-9.-]+\/[a-zA-Z0-9._-]+$/.test(process.env.AI_GATEWAY_MODEL ?? "");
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
  const budget = 30000;
  const deadline = performance.now() + budget;
  const signal = AbortSignal.timeout(budget);
  const expired = () => signal.aborted || performance.now() >= deadline;
  // JWKS verification cannot be cancelled. Race only the wait, so late
  // completion has no continuation that can start inference.
  const timeout = new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("Judge unavailable")), { once: true });
  });
  const token = await Promise.race([judgeToken(), timeout]);
  // Check the already verified bearer before any submission reaches Workflow.
  if (expired() || decodeJwt(token).deployment_id !== process.env.VERCEL_DEPLOYMENT_ID) {
    throw new Error("Judge unavailable");
  }
  const attempts = await Promise.race([guarded("{humanities}:attempts:v1",
    "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n"), timeout]);
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 12 || expired()) {
    throw new Error("Judge unavailable");
  }
  if (syntheticApproved && text === samples.failure) throw new Error("Judge unavailable");
  const host = process.env.VERCEL_URL;
  if (!/^humanities-board-[a-z0-9-]+-nemeia\.vercel\.app$/.test(host ?? "")) throw new Error("Judge unavailable");
  const turn = randomBytes(16).toString("hex");
  const reserved = await Promise.race([guarded(reviewKey(turn, token),
    "if redis.call('SET',KEYS[1],'new','NX','EX',60) then return 1 else return 0 end"), timeout]);
  if (reserved !== 1 || expired()) throw new Error("Judge unavailable");
  const client = new Client({
    baseUrl: "https://" + host, redirect: "error",
    auth: { vercelOidc: { token: async () => token } },
    headers: { "x-board-review": turn },
  });
  const { session, delivery } = await Promise.race([client.sessions.create({
    signal, reconnect: false,
    message: JSON.stringify({ channel, parent, recentReplies, text }),
    outputSchema: {
      type: "object", additionalProperties: false, required: ["decision"],
      properties: { decision: { type: "string", enum: ["APPROVE", "COMMENT", "REQUEST_CHANGES", "REJECT"] } },
    },
  }), timeout]);
  let ended = false, decision, completed = false;
  try {
    const result = await Promise.race([delivery.result({ signal }), timeout]);
    ended = result.sessionEnded === true;
    if (expired() || result.status !== "completed" || result.outcome !== "handled" ||
        result.interactions.length || !result.data || Object.keys(result.data).length !== 1 ||
        !Object.hasOwn(result.data, "decision")) throw new Error("Judge unavailable");
    const review = reviewResult(result.data.decision);
    decision = review.decision;
    return review;
  } finally {
    try {
      // The idle timeout bounds abandoned sessions. Never accept a late verdict.
      if (!ended) await session.end({ signal: AbortSignal.timeout(2000) }).catch(() => {
        console.warn("Review session close unavailable");
        throw new Error("Judge unavailable");
      });
      if (expired()) throw new Error("Judge unavailable");
      completed = !!decision;
    } finally {
      if (process.env.VERCEL_ENV === "production") try {
        const input = { channel, reply: parent !== null, recentReplies: recentReplies.length, characters: text.length };
        // Only brief plain prose after the judge's privacy and safety checks.
        // Exclude identifiers, links, tokens, contact details and personal disclosures.
        if (completed && (decision === "APPROVE" || decision === "COMMENT") && text.length <= 400 &&
            /^[A-Za-z ,;?!.'’-]+$/u.test(text) && !/[A-Za-z]{21}|[a-z]\.[a-z]/i.test(text) &&
            !/\b(i|my|me|mine|our|address|name|phone|email|contact|password|secret|key|token|credential|login|account)\b/i.test(text)) {
          input.text = text;
        }
        const ref = reviewRef(session.id);
        const output = completed ? { decision } : { review: "unavailable" };
        after(async () => { await joinTurn(ref, "R", { input, output }); });
      } catch { console.warn("Eve trace scheduling unavailable"); }
    }
  }
}

export async function permitted() {
  return connected() && await guarded(permit, "return 1") === 1;
}
