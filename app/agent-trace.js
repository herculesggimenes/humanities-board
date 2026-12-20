import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { after } from "next/server";
import { start, finish, deliver, reviewRef } from "./laminar.mjs";

const current = new AsyncLocalStorage();

// Next Route Handlers are not eve spans. Trace them once, without request
// fields, fetch instrumentation, responses, actor IDs or exception text.
const routes = new Set(["auth.signin", "auth.login", "auth.signout", "human.view",
  "human.submit", "api.read", "api.submit", "agent.turn", "agent.console"]);
export function traced(name, handler) {
  if (!routes.has(name)) throw new Error("Unknown route");
  return async function handle(request) {
    if (process.env.VERCEL_ENV !== "production") return handler(request);
    const spans = [start(name)];
    let outcome = "error";
    try {
      const response = await current.run(spans, () => handler(request));
      outcome = response.ok ? "returned" : response.status === 422 ? "dropped" :
        response.status === 303 ? "redirect" : response.status < 500 ? "denied" : "unavailable";
      return response;
    } finally {
      finish(spans[0], outcome);
      try {
        after(async () => { await deliver(spans, 5000); });
      } catch {
        console.warn("Board trace scheduling unavailable");
      }
    }
  };
}

function details(step) {
  const span = current.getStore()?.findLast(item => item.name === "board." + step);
  return span && (span.attributes ??= []);
}

export function reviewStarted(id) {
  details("judge")?.push({ key: "board.review.ref", value: { stringValue: reviewRef(id) } });
}

export function draftUsage(usage) {
  const fields = details("draft");
  if (!fields) return;
  for (const [field, count] of [["input", usage?.prompt_tokens], ["output", usage?.completion_tokens]]) {
    if (Number.isSafeInteger(count) && count >= 0) {
      fields.push({ key: "gen_ai.usage." + field + "_tokens", value: { intValue: String(count) } });
    }
  }
}

// Only static, published test examples can leave as prose. Never export free-form
// inputs, rejected text, the thread context, a generated draft or model explanations.
export function publishedExample(text, samples) {
  const example = [samples.root, samples.reply].find(value => value === text);
  if (example) details("store")?.push({ key: "board.example", value: { stringValue: example } });
}

export async function traceStep(step, run) {
  const spans = current.getStore();
  if (!spans || !["judge", "quota", "store", "lookup", "post", "reply", "whoami", "read", "draft", "send"].includes(step)) return run();
  const span = start(step, spans[0]);
  spans.push(span);
  if (step === "judge" || step === "draft") {
    const model = process.env.AI_GATEWAY_MODEL;
    if (/^[a-z0-9.-]+\/[a-zA-Z0-9._-]+$/.test(model ?? "")) {
      details(step).push({ key: "gen_ai.request.model", value: { stringValue: model } });
    }
  }
  let outcome = "error";
  try {
    const value = await run();
    if (step === "post" || step === "reply") {
      outcome = value.ok ? "accepted" : value.status === 422 ? "dropped" : "failed";
    } else if (step === "quota") outcome = value === 1 ? "reserved" : "limited";
    else if (step === "send" && value?.limited) outcome = "limited";
    else if (step === "send" && value?.dropped) outcome = "dropped";
    else if (step !== "judge") outcome = "returned";
    else if (["APPROVE", "COMMENT", "REQUEST_CHANGES", "REJECT"].includes(value.decision)) {
      outcome = value.decision;
    }
    return value;
  } finally {
    finish(span, outcome);
  }
}
