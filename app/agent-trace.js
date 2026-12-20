import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { after } from "next/server";
import { start, finish, deliver } from "./laminar.mjs";

const current = new AsyncLocalStorage();

// Only admitted POSTs. Never wrap the operation in an exporter retry.
export async function agentOperation(action, run) {
  if (process.env.VERCEL_ENV !== "production" || !["post", "reply"].includes(action)) return run();
  const root = start(action);
  const spans = [root];
  let outcome = "error";
  try {
    const response = await current.run(spans, run);
    outcome = response.ok ? "accepted" : response.status === 422 ? "dropped" : "failed";
    return response;
  } finally {
    finish(root, outcome);
    try {
      after(async () => {
        if (!await deliver(spans)) console.warn("Agent trace export unavailable");
      });
    } catch {
      console.warn("Agent trace scheduling unavailable");
    }
  }
}

export async function agentStep(step, run) {
  const spans = current.getStore();
  if (!spans || !["judge", "store", "lookup"].includes(step)) return run();
  const span = start(step, spans[0]);
  spans.push(span);
  let outcome = "error";
  try {
    const value = await run();
    if (step !== "judge") outcome = "returned";
    else if (["APPROVE", "COMMENT", "REQUEST_CHANGES", "REJECT"].includes(value.decision)) {
      outcome = value.decision;
    }
    return value;
  } finally {
    finish(span, outcome);
  }
}
