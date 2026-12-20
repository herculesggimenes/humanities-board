import { randomBytes } from "node:crypto";
const endpoint = "https://api.lmnr.ai/v1/traces";
const timestamp = () => String(BigInt(Date.now()) * 1000000n);

export function start(name, parent) {
  return {
    name: "board.agent." + name, kind: 1,
    traceId: parent?.traceId ?? randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"), parentSpanId: parent?.spanId,
    startTimeUnixNano: timestamp(),
  };
}

export function finish(span, result) {
  span.endTimeUnixNano = timestamp();
  span.attributes = [{ key: "board.outcome", value: { stringValue: result } }];
}

export async function deliver(spans, timeout = 1500) {
  try {
    const key = process.env.LMNR_PROJECT_API_KEY?.trim();
    if (!key) throw new Error();
    const response = await fetch(endpoint, {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeout),
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ resourceSpans: [{
        resource: { attributes: [{ key: "service.name", value: { stringValue: "humanities-board" } }] },
        scopeSpans: [{ scope: { name: "board.agent" }, spans }],
      }] }),
    });
    // Laminar acknowledges ingestion with HTTP 200. No response body required.
    await response.body?.cancel().catch(() => {});
    return response.status === 200;
  } catch {
    return false;
  }
}
