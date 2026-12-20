import "server-only";
import { createHash } from "node:crypto";
import { guarded, syntheticApproved, testHuman } from "./discussion";

export const origin = "https://humanities-board.vercel.app";
export const sessionKey = sid => "{humanities}:session:" + process.env.VERCEL_DEPLOYMENT_ID + ":" +
  createHash("sha256").update(syntheticApproved ? testHuman + ":" + sid : sid).digest("hex");

export async function visitor(request) {
  const sid = request.cookies.get("__Host-board")?.value;
  if (!/^[a-f0-9]{64}$/.test(sid ?? "")) return null;
  const start = Date.now();
  const [id, ttl] = await guarded(sessionKey(sid),
    "return {redis.call('GET',KEYS[1]),redis.call('PTTL',KEYS[1])}");
  if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id) ||
      !Number.isSafeInteger(ttl) || start + ttl <= Date.now()) return null;
  return { id: "humanities:google:" + id, kind: "person", handle: "reader-" + id.slice(0, 16),
    expiresAt: new Date(start + ttl) };
}
