import { eveChannel } from "eve/channels/eve";
import type { AuthFn } from "eve/channels/auth";
import { reviewKey, guarded, verifyReviewer } from "../../app/review-access.mjs";

// No default team-wide auth, user cookies, follow-ups, operator or info access.
const board: AuthFn<Request> = async request => {
  try {
    const path = new URL(request.url).pathname;
    const create = request.method === "POST" && path === "/eve/v1/session";
    if (!create && !(request.method === "GET" && /^\/eve\/v1\/session\/[^/]+\/stream$/.test(path)) &&
        !(request.method === "POST" && /^\/eve\/v1\/session\/[^/]+\/end$/.test(path))) return null;
    const token = /^Bearer ([^ ]+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const turn = request.headers.get("x-board-review");
    if (!token || !turn || !/^[a-f0-9]{32}$/.test(turn)) return null;
    await verifyReviewer(token);
    // One creation per admitted review. Redis remembers no text, actor or bearer.
    const accepted = await guarded(reviewKey(turn, token), create
      ? "if redis.call('GET',KEYS[1]) ~= 'new' then return 0 end; redis.call('SET',KEYS[1],'active','KEEPTTL'); return 1"
      : "if redis.call('GET',KEYS[1]) == 'active' then return 1 else return 0 end");
    if (accepted !== 1) return null;
    return { authenticator: "board", principalId: turn, principalType: "user", attributes: {} };
  } catch { return null; }
};

export default eveChannel({ auth: [board], audience: "private" });
