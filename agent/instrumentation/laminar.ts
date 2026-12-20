import { otelIntegration, type SpanExporter } from "eve/instrumentation/otel";
import { deliver, reviewRef } from "../../app/laminar.mjs";

// Reconstruct the wire object. Never serialize a ReadableSpan or provider metadata.
type Span = {
  spanContext(): { traceId: string; spanId: string };
  parentSpanContext?: { spanId: string };
  name: string;
  attributes: Record<string, unknown>;
  startTime: [number, number];
  endTime: [number, number];
  status: { code: number };
};
function nanos([seconds, fraction]: [number, number]) {
  return String(BigInt(seconds) * 1_000_000_000n + BigInt(fraction));
}

const counts = new Set([
  "gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens",
  "gen_ai.usage.cache_read.input_tokens", "gen_ai.usage.cache_write.input_tokens",
  "agent.usage.input_tokens", "agent.usage.output_tokens",
  "agent.usage.cache_read_tokens", "agent.usage.cache_write_tokens",
]);
const costs = new Set(["agent.usage.cost_usd", "gen_ai.usage.cost", "gen_ai.usage.gateway_cost",
  "gen_ai.usage.input_cost", "gen_ai.usage.output_cost"]);
const models = new Set(["gen_ai.request.model", "gen_ai.response.model", "agent.model.id"]);
const finishes = new Set(["stop", "length", "content-filter", "tool-calls", "error", "other", "unknown"]);
function diagnostic(key: string, value: unknown) {
  if (counts.has(key) && typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
    return { key, value: { intValue: String(value) } };
  if (costs.has(key) && typeof value === "number" && Number.isFinite(value) && value >= 0)
    return { key, value: { doubleValue: value } };
  if (models.has(key) && typeof value === "string" &&
      (value === process.env.AI_GATEWAY_MODEL || /^(?:openai\/)?gpt-4\.1-mini(?:-\d{4}-\d{2}-\d{2})?$/.test(value)))
    return { key, value: { stringValue: value } };
  if (key === "gen_ai.provider.name" && (value === "openai" || value === "gateway"))
    return { key, value: { stringValue: value } };
  if (key === "gen_ai.response.finish_reasons" && Array.isArray(value) && value.length === 1 &&
      typeof value[0] === "string" && finishes.has(value[0]))
    return { key, value: { arrayValue: { values: [{ stringValue: value[0] }] } } };
  return null;
}

function metadata(value: unknown) {
  const span = value as Span;
  const { traceId, spanId } = span.spanContext();
  const parentSpanId = span.parentSpanContext?.spanId;
  if (!/^[a-f0-9]{32}$/.test(traceId) || !/^[a-f0-9]{16}$/.test(spanId) ||
      (parentSpanId !== undefined && !/^[a-f0-9]{16}$/.test(parentSpanId))) throw new Error();
  const operation = span.name.startsWith("chat ") ? "model" :
    span.name.startsWith("invoke_agent ") ? "turn" :
    span.name.startsWith("decision ") ? "decision" :
    span.name === "agent.step" ? "step" : "operation";
  const attributes = [];
  for (const [key, raw] of Object.entries(span.attributes)) {
    if (key === "agent.run.id" && typeof raw === "string" && /^[a-f0-9]{32}$/.test(raw))
      attributes.push({ key: "board.review.ref", value: { stringValue: raw } });
    const field = diagnostic(key, raw);
    if (field) attributes.push(field);
  }
  return {
    name: "board.eve." + operation, kind: 1, traceId, spanId, parentSpanId, attributes,
    startTimeUnixNano: nanos(span.startTime), endTimeUnixNano: nanos(span.endTime),
    status: { code: span.status.code === 2 ? 2 : span.status.code === 1 ? 1 : 0 },
  };
}

const exporter: SpanExporter = {
  export(spans, done) {
    if (process.env.VERCEL_ENV !== "production") return done({ code: 0 });
    void Promise.resolve().then(() => deliver(spans.map(metadata), 5000))
      .then(ok => done({ code: ok ? 0 : 1 }), () => {
        console.warn("Laminar span projection unavailable");
        done({ code: 1 });
      });
  },
  async shutdown() {},
};

export default otelIntegration({
  exportPolicy: {
    span: () => ({ redact: true, inputs: true, outputs: true }),
    attribute: ({ key, value }) => key === "agent.run.id" && typeof value === "string"
      ? { replace: true, value: reviewRef(value) }
      : { emit: diagnostic(key, value) !== null },
  },
  traceExporter: exporter,
});
