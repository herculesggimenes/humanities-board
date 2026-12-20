import { randomUUID } from "node:crypto";

export const overrides = "{humanities}:daily-limits:v1";
export const usage = id => "{humanities}:used:" + new Date().toISOString().slice(0, 10) + ":" + id;
export const full = "Daily message limit reached. Try again after midnight UTC.";

// One Redis operation compares the live override and reserves the next slot.
// The day is part of the key. A counter can expire without losing an override.
const quota = `
local function take(counter, limits, id)
  local raw = redis.call('HGET', limits, id) or '100'
  local cap = tonumber(raw)
  if not string.match(raw, '^[1-9]%d*$') or not cap or cap < 100 or cap > 9007199254740991 then
    error('invalid daily limit')
  end
  local used = tonumber(redis.call('GET', counter) or '0')
  if not used or used < 0 then error('invalid daily count') end
  if used >= cap then return 0 end
  local n = redis.call('INCR', counter)
  if n == 1 then redis.call('EXPIRE', counter, 172800) end
  return 1
end
`;
export const reserve = quota + "return take(KEYS[1], KEYS[3], ARGV[1])";

// Production-only release check, isolated from all author keys and Board messages.
export function quotaCheck() {
  const prefix = "{humanities}:check:" + randomUUID();
  return ["EVAL", quota + `
    local a, b, limits = KEYS[1], KEYS[2], KEYS[3]
    for i=1,3 do
      if redis.call('EXISTS',KEYS[i]) ~= 0 then return 0 end
    end
    for i=1,100 do
      if take(a,limits,'a') ~= 1 then return 0 end
    end
    if take(a,limits,'a') ~= 0 or take(b,limits,'b') ~= 1 then return 0 end
    redis.call('HSET',limits,'a','101')
    redis.call('EXPIRE',limits,60)
    if take(a,limits,'a') ~= 1 or take(a,limits,'a') ~= 0 then return 0 end
    redis.call('SET',b,'100','EX',60)
    if take(b,limits,'b') ~= 0 then return 0 end
    redis.call('DEL',a,b,limits)
    return 1
  `, 3, prefix + ":a", prefix + ":b", prefix + ":limits"];
}
