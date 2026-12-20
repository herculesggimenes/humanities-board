import { createHash, randomBytes } from "node:crypto";
const endpoint = "https://api.lmnr.ai/v1/traces";
const timestamp = () => String(BigInt(Date.now()) * 1000000n);

// A single-use correlation value, never the Workflow session handle.
export function reviewRef(id) {
  return createHash("sha256").update("board-review:" + id).digest("hex").slice(0, 32);
}

export function start(name, parent) {
  return {
    name: "board." + name, kind: 1,
    traceId: parent?.traceId ?? randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"), parentSpanId: parent?.spanId,
    startTimeUnixNano: timestamp(),
  };
}

export function finish(span, result) {
  span.endTimeUnixNano = timestamp();
  span.attributes ??= [];
  span.attributes.push({ key: "board.outcome", value: { stringValue: result } });
}

export async function deliver(spans, timeout = 1500) {
  try {
    const key = process.env.LMNR_PROJECT_API_KEY?.trim();
    if (!key) { console.warn("Laminar key unavailable"); return false; }
    const response = await fetch(endpoint, {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeout),
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ resourceSpans: [{
        resource: { attributes: [{ key: "service.name", value: { stringValue: "humanities-board" } }] },
        scopeSpans: [{ scope: { name: "humanities-board" }, spans }],
      }] }),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      console.warn("Laminar HTTP refusal", response.status);
      return false;
    }
    const body = await response.text();
    if (body.trim() && response.headers.get("content-type")?.includes("application/json")) {
      const partial = JSON.parse(body)?.partialSuccess;
      if (partial && (Number(partial.rejectedSpans ?? 0) !== 0 || partial.errorMessage)) {
        console.warn("Laminar partial acknowledgment");
        return false;
      }
    }
    return true;
  } catch {
    console.warn("Laminar transport or acknowledgment unavailable");
    return false;
  }
}
