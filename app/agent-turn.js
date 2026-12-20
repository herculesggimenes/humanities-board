import "server-only";
import { createHash } from "node:crypto";
import { guarded, pilotApproved, publishing } from "./discussion";

const deployment = () => process.env.VERCEL_DEPLOYMENT_ID;
const turn = () => "{humanities}:turn:" + deployment();
const digest = (re, text) => createHash("sha256").update(JSON.stringify([re, text])).digest("hex");
const ttl = "local t=redis.call('PTTL',KEYS[1]); if t<=0 or t>900000 then return 0 end; ";

export async function runnerSelected() {
  return pilotApproved && publishing && await guarded("{humanities}:runner:" + deployment(),
    ttl + "if redis.call('GET',KEYS[1])==ARGV[1] then return 1 else return 0 end", deployment()) === 1;
}

// Only a separate operator selection enables reading the designated opening.
// Choosing the hosted model never enables the operator-supplied text path.
export async function selection() {
  const value = await guarded(turn(), ttl + "return redis.call('GET',KEYS[1])");
  const match = typeof value === "string" && /^(codex|gateway):([1-9][0-9]{0,18})$/.exec(value);
  return match ? { mode: match[1], root: match[2] } : null;
}

async function advance(expected, next) {
  return await guarded(turn(), ttl +
    "if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end; redis.call('SET',KEYS[1],ARGV[2],'KEEPTTL'); return 1",
    expected, next) === 1;
}

// Concurrent readers can see the same opening. Only one submission can claim it.
// A failure after claim leaves the ticket spent until expiry, with no retry.
export function claimRoot({ mode, root }, nonce) {
  return advance(mode + ":" + root, "running:" + nonce);
}

export function authorizeReply(nonce, re, text) {
  return advance("running:" + nonce, "send:" + digest(re, text));
}

export async function consumeReply({ re, text }) {
  if (typeof re !== "string") return false;
  const hash = digest(re, text);
  return advance("send:" + hash, "spent:" + hash);
}

export async function stillAuthorized({ re, text }) {
  return await guarded(turn(), ttl + "if redis.call('GET',KEYS[1])==ARGV[1] then return 1 else return 0 end",
    "spent:" + digest(re, text)) === 1;
}
