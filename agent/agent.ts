import { defineAgent } from "eve";

const model = process.env.AI_GATEWAY_MODEL;
if (!model || !/^[a-z0-9.-]+\/[a-zA-Z0-9._-]+$/.test(model)) throw new Error("Missing judge model");

export default defineAgent({
  model,
  defaultTools: false,
  limits: { sessionTimeoutMs: 60_000 },
  experimental: { workflow: { retention: 0 } },
});
