import { otelIntegration, type SpanExporter } from "eve/instrumentation/otel";
import { deliver, field, joinTurn, reviewRef } from "../../app/laminar.mjs";

// Reconstruct the wire object. Never serialize a ReadableSpan or provider metadata.
type Span = {
  spanContext(): { traceId: string; spanId: string };
  parentSpanContext?: { spanId: string };
  parentSpanId?: string;
  name: string;
  attributes: Record<string, unknown>;
  startTime: [number, number];
  endTime: [number, number];
  status: { code: number };
};
function nanos([seconds, fraction]: [number, number]) {
  if (!Number.isSafeInteger(seconds) || seconds < 0 || !Number.isInteger(fraction) ||
      fraction < 0 || fraction >= 1_000_000_000) throw new Error();
  const value = BigInt(seconds) * 1_000_000_000n + BigInt(fraction);
  if (value <= 0n || value > 0xffffffffffffffffn) throw new Error();
  return value.toString();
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
  const operation = span.name.startsWith("chat ") ? "model" :
    /^invoke_agent(?: |$)/.test(span.name) ? "turn" :
    span.name.startsWith("decision ") ? "decision" :
    span.name.startsWith("execute_tool ") ? "tool" :
    span.name === "agent.step" ? "step" : null;
  // Eve sets agent.run.id to the session ID on each execution span.
  // The export policy below has already replaced it with reviewRef.
  const ref = span.attributes["agent.run.id"];
  if (!operation || typeof ref !== "string" || !/^[a-f0-9]{32}$/.test(ref)) return null;
  const { traceId, spanId } = span.spanContext();
  const parentSpanId = span.parentSpanContext?.spanId ?? span.parentSpanId;
  if (typeof traceId !== "string" || typeof spanId !== "string" || parentSpanId === spanId ||
      (parentSpanId !== undefined && typeof parentSpanId !== "string") ||
      !/^(?!0+$)[a-f0-9]{32}$/.test(traceId) || !/^(?!0+$)[a-f0-9]{16}$/.test(spanId) ||
      (parentSpanId !== undefined && !/^(?!0+$)[a-f0-9]{16}$/.test(parentSpanId))) return null;
  const model = operation === "model";
  const attributes: unknown[] = [field("lmnr.span.type", model ? "LLM" : "DEFAULT")];
  const input: Record<string, unknown> = { operation };
  const output: Record<string, unknown> = { status: span.status.code === 2 ? "error" : "ended" };
  for (const [key, raw] of Object.entries(span.attributes)) {
    const item = diagnostic(key, raw);
    if (!item) continue;
    if (key === "gen_ai.request.model") input.model = raw;
    else if (key === "gen_ai.response.finish_reasons") output.finish = raw;
    else if (counts.has(key) || costs.has(key)) output[key] = raw;
    if (!model && key.startsWith("gen_ai.usage.")) continue;
    if (key === "gen_ai.provider.name") attributes.push(field("gen_ai.system", raw));
    if (key === "gen_ai.usage.cache_read.input_tokens") item.key = "gen_ai.usage.cache_read_input_tokens";
    if (key === "gen_ai.usage.cache_write.input_tokens") item.key = "gen_ai.usage.cache_creation_input_tokens";
    attributes.push(item);
  }
  attributes.push(field("lmnr.span.input", input), field("lmnr.span.output", output));
  const projected = {
    name: "eve." + operation, kind: model ? 3 : 1, traceId, spanId, parentSpanId, attributes,
    startTimeUnixNano: nanos(span.startTime), endTimeUnixNano: nanos(span.endTime),
    status: { code: span.status.code === 2 ? 2 : span.status.code === 1 ? 1 : 0 },
  };
  if (BigInt(projected.endTimeUnixNano) < BigInt(projected.startTimeUnixNano)) throw new Error();
  return { ref, projected };
}

const exporter: SpanExporter = {
  export(spans, done) {
    if (process.env.VERCEL_ENV !== "production") return done({ code: 0 });
    void Promise.resolve().then(async () => {
      const children: unknown[] = [];
      const jobs: Promise<boolean>[] = [];
      for (const source of spans) {
        try {
          const item = metadata(source);
          if (!item) continue;
          if (item.projected.name === "eve.turn") jobs.push(joinTurn(item.ref, "T", item.projected));
          else children.push(item.projected);
        } catch {
          console.warn("Skipped malformed eve span");
        }
      }
      if (children.length) jobs.push(deliver(children));
      return (await Promise.allSettled(jobs)).every(job => job.status === "fulfilled" && job.value);
    })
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
