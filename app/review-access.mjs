import { createHash } from "node:crypto";
import { permit, pilotMain, pilotPermit } from "./pilot.mjs";

// Only one reviewed mode at a time.
export const releaseApproved = false;
export const syntheticApproved = false;
export const pilotApproved = true;
export const restricted = syntheticApproved || pilotApproved;
export const publishing = [releaseApproved, syntheticApproved, pilotApproved].filter(Boolean).length === 1;

export const testHuman = process.env.BOARD_TEST_GOOGLE_EMAIL;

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

// The original continuous pilot follows this project's protected main only.
// The application has no route to create, renew or retarget it.
export async function guarded(key, script, ...args) {
  return guardedWithin(3000, key, script, ...args);
}

export async function guardedWithin(timeout, key, script, ...args) {
  if (!connected()) throw new Error("Storage unavailable");
  const target = process.env.VERCEL_DEPLOYMENT_ID + ":" + process.env.VERCEL_GIT_COMMIT_SHA;
  const guard = [
    "local value, ttl = redis.call('GET',KEYS[2]), redis.call('PTTL',KEYS[2])",
    "local allowed = value == ARGV[#ARGV] and ttl > 0",
    pilotApproved && publishing
      ? "allowed = allowed or (ttl == -1 and value == 'continuous:' .. ARGV[#ARGV])"
      : "",
    pilotApproved && publishing && pilotMain()
      ? "allowed = allowed or (ttl == -1 and value == '" + pilotPermit + "')"
      : "",
    "if not allowed then return redis.error_reply('closed') end",
  ].join("\n");
  const keys = Array.isArray(key) ? [key[0], permit, ...key.slice(1)] : [key, permit];
  const command = ["EVAL", guard + "\n" + script, keys.length, ...keys, ...args, target];
  const response = await fetch(process.env.KV_REST_API_URL, {
    method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeout),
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

export function reviewKey(turn, token) {
  return "{humanities}:review:" + createHash("sha256").update(turn + ":" + token).digest("hex");
}

export async function verifyReviewer(token) {
  const expected = judgeIdentity();
  if (!expected || !pilotMain() || !pilotApproved || !publishing || !connected()) throw new Error("Closed");
  const { verifyVercelOidcToken } = await import("@vercel/oidc");
  const { payload } = await verifyVercelOidcToken(token, {
    ...expected, algorithms: ["RS256"], requiredClaims: ["exp", "sub"],
  });
  if (payload.aud !== expected.audience || payload.sub !== expected.subject ||
      Object.hasOwn(payload, "external_sub") || !Number.isSafeInteger(payload.exp) ||
      payload.exp * 1000 <= Date.now()) throw new Error("Judge unavailable");
  if (payload.deployment_id !== process.env.VERCEL_DEPLOYMENT_ID) throw new Error("Closed");
}
