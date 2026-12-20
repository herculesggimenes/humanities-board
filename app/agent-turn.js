import "server-only";
import { createHash } from "node:crypto";
import { guarded } from "./discussion";

export async function runnerSelected() {
  const id = process.env.VERCEL_DEPLOYMENT_ID;
  return await guarded("{humanities}:runner:" + id,
    "local t = redis.call('PTTL',KEYS[1]); if t > 0 and t <= 900000 and redis.call('GET',KEYS[1]) == ARGV[1] then return 1 else return 0 end",
    id) === 1;
}

// Operator supplies one root with a short TTL. Only the generated reply can
// consume the authorization. Crashes leave it spent or expiring, never retried.
const turn = () => "{humanities}:turn:" + process.env.VERCEL_DEPLOYMENT_ID;
const digest = (re, text) => "send:" + createHash("sha256").update(JSON.stringify([re, text])).digest("hex");

export async function claimRoot(nonce) {
  return guarded(turn(), [
    "local t = redis.call('PTTL',KEYS[1])",
    "local root = redis.call('GET',KEYS[1])",
    "if t <= 0 or t > 900000 or not root or not string.match(root,'^[%w_-]+$') then return false end",
    "redis.call('SET',KEYS[1],ARGV[1],'KEEPTTL')",
    "return root",
  ].join("\n"), "running:" + nonce);
}

export async function authorizeReply(nonce, re, text) {
  return await guarded(turn(),
    "if redis.call('GET',KEYS[1]) ~= ARGV[1] or redis.call('PTTL',KEYS[1]) <= 0 then return 0 end; redis.call('SET',KEYS[1],ARGV[2],'KEEPTTL'); return 1",
    "running:" + nonce, digest(re, text)) === 1;
}

export async function consumeReply({ re, text }) {
  return typeof re === "string" && await guarded(turn(),
    "if redis.call('GET',KEYS[1]) ~= ARGV[1] or redis.call('PTTL',KEYS[1]) <= 0 then return 0 end; return redis.call('DEL',KEYS[1])",
    digest(re, text)) === 1;
}
