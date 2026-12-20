import { createHash } from "node:crypto";
const endpoint = "https://api.lmnr.ai/v1/traces";
const timestamp = () => String(BigInt(Date.now()) * 1000000n);

// A single-use correlation value, never the Workflow session handle.
export function reviewRef(id) {
  return createHash("sha256").update("board-review:" + id).digest("hex").slice(0, 32);
}

export function field(key, value) {
  return { key, value: { stringValue: typeof value === "string" ? value : JSON.stringify(value) } };
}

// One real eve client invocation per single-turn session. Never copy the
// conversation, OIDC context, unvalidated model output or exception text.
export function execution(id, started, input, decision) {
  const traceId = reviewRef(id);
  return {
    name: "eve.review", kind: 3, traceId, spanId: traceId.slice(0, 16),
    startTimeUnixNano: String(BigInt(started) * 1000000n), endTimeUnixNano: timestamp(),
    status: { code: decision ? 1 : 2 },
    attributes: [field("lmnr.span.input", input),
      field("lmnr.span.output", decision ? { decision } : { status: "unavailable" })],
  };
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
