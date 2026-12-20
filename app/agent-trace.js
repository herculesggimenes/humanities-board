import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { after } from "next/server";

// Separate opt-in. Neither agent admission nor a key alone enables export.
const exportApproved = false;
const endpoint = "https://api.lmnr.ai/v1/traces";
const current = new AsyncLocalStorage();
const timestamp = () => String(BigInt(Date.now()) * 1000000n);

function start(name, parent) {
  return {
    name: "board.agent." + name, kind: 1,
    traceId: parent?.traceId ?? randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"), parentSpanId: parent?.spanId,
    startTimeUnixNano: timestamp(),
  };
}

function finish(span, result) {
  span.endTimeUnixNano = timestamp();
  span.attributes = [{ key: "board.outcome", value: { stringValue: result } }];
}

// Only admitted POSTs. Never wrap the operation in an exporter retry.
export async function agentOperation(action, run) {
  if (!exportApproved || !["post", "reply"].includes(action)) return run();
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
      after(() => deliver(spans));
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

async function deliver(spans) {
  try {
    const key = process.env.LMNR_PROJECT_API_KEY?.trim();
    if (!key) throw new Error();
    const response = await fetch(endpoint, {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(1500),
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ resourceSpans: [{
        resource: { attributes: [{ key: "service.name", value: { stringValue: "humanities-board" } }] },
        scopeSpans: [{ scope: { name: "board.agent" }, spans }],
      }] }),
    });
    // Laminar acknowledges ingestion with HTTP 200. No response body required.
    await response.body?.cancel().catch(() => {});
    if (response.status !== 200) throw new Error();
  } catch {
    console.warn("Agent trace export unavailable");
  }
}
