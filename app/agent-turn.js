import "server-only";
import { createHash } from "node:crypto";
import { channels, guarded, pilotApproved, publishing } from "./discussion";

export const page = 4;
export const messageId = id => typeof id === "string" && /^[1-9][0-9]{0,14}$/.test(id);
export const older = value => typeof value === "string" && /^\d{1,15}\.\d{1,15}$/.test(value);
const runner = () => "{humanities}:runner:" + process.env.VERCEL_DEPLOYMENT_ID;
const ticket = ({ scope, target }) =>
  "{humanities}:turn:" + process.env.VERCEL_DEPLOYMENT_ID + ":" + scope.id + ":" + target;
const live = `local function live(k)
  local t=redis.call('PTTL',k)
  return t>0 and t<=900000
end
`;

// A fresh window ID prevents another window from inheriting unspent turns.
export async function windowScope() {
  if (!pilotApproved || !publishing) return null;
  const value = await guarded(runner(), live + "if live(KEYS[1]) then return redis.call('GET',KEYS[1]) end");
  const match = typeof value === "string" && /^([a-f0-9]{32}):([a-z,]+)$/.exec(value);
  if (!match) return null;
  const names = match[2].split(",");
  if (new Set(names).size !== names.length || !names.every(c => channels.includes(c))) return null;
  return { id: match[1], names, value };
}

// guarded inserts the human pilot permit at KEYS[2]. Check both expiring
// keys in the same operation, including at the last check before storage.
async function advance(turn, expected, next) {
  return await guarded([ticket(turn), runner()], live + `
    if not live(KEYS[1]) or not live(KEYS[3]) or redis.call('GET',KEYS[3])~=ARGV[1]
      or redis.call('GET',KEYS[1])~=ARGV[2] then return 0 end
    if ARGV[3]~='' then redis.call('SET',KEYS[1],ARGV[3],'KEEPTTL') end
    return 1`, turn.scope.value, expected, next ?? "") === 1;
}

const place = t => [t.channel, t.root, t.after].join(":");
const pending = t => "send:" + place(t) + ":" + t.id + ":" + digest(t);
const digest = t => createHash("sha256").update(JSON.stringify(
  [t.scope.value, place(t), t.target, t.id, t.text])).digest("hex");

export function claim(turn) {
  return advance(turn, "gateway:" + place(turn), "running:" + turn.id);
}

export function authorizeReply(turn) {
  return advance(turn, "running:" + turn.id, pending(turn));
}

export async function consumeReply(scope, { re: target, text, noSync }) {
  if (!messageId(target) || noSync !== true) return null;
  const turn = { scope, target, text };
  const value = await guarded(ticket(turn), "return redis.call('GET',KEYS[1])");
  if (typeof value !== "string") return null;
  const [state, channel, root, after, id] = value.split(":");
  if (state !== "send" || !scope.names.includes(channel) || !messageId(root) || !messageId(after)) return null;
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) return null;
  Object.assign(turn, { channel, root, after, id });
  const hash = digest(turn);
  return await advance(turn, pending(turn), "spent:" + hash) ? turn : null;
}

export function stillAuthorized(turn) {
  return advance(turn, "spent:" + digest(turn));
}
