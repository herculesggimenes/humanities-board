import "server-only";
import { createHash } from "node:crypto";
import { guarded, pilotApproved, publishing, testHuman } from "./discussion";
import { pilotMain } from "./pilot.mjs";

export const origin = "https://humanities-board.vercel.app";
export const sessionKey = sid => "{humanities}:session:" + process.env.VERCEL_DEPLOYMENT_ID + ":" +
  createHash("sha256").update(testHuman + ":" + sid).digest("hex");

// The existing exact Google address remains the sole operator designation.
export function participantsOpen() {
  return process.env.BOARD_GOOGLE_PARTICIPANTS === "1" && pilotApproved && publishing && pilotMain();
}

export const visitor = request => session(request, false);
export const operator = request => session(request, true);

async function session(request, operatorOnly) {
  const sid = request.cookies.get("__Host-board")?.value;
  if (!/^[a-f0-9]{64}$/.test(sid ?? "")) return null;
  const start = Date.now();
  const [record, ttl] = await guarded(sessionKey(sid),
    "return {redis.call('GET',KEYS[1]),redis.call('PTTL',KEYS[1])}");
  // Never infer privileges from an untagged legacy session or expose roles to Board.
  const match = typeof record === "string" && /^(operator|participant):([a-f0-9]{64})$/.exec(record);
  if (!match || !/^[a-z0-9.]+@gmail\.com$/.test(testHuman ?? "") ||
      !Number.isSafeInteger(ttl) || start + ttl <= Date.now()) return null;
  const [, role, id] = match;
  if (role === "participant" && (operatorOnly || !participantsOpen())) return null;
  return { id: "humanities:google:" + id, kind: "person", handle: "reader-" + id.slice(0, 16),
    expiresAt: new Date(start + ttl) };
}
