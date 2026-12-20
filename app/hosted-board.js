import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { oidcTokens } from "@vercel/board/access";
import { origin, visitor } from "./visitor";
import { countryCode, flagInspector } from "./country";
import { board } from "@vercel/board";
import { postgres } from "@vercel/board/backend-postgres";
import { vercelBlob } from "@vercel/board/backend-postgres/blob-vercel";
import { inspector } from "@vercel/board/inspect";
import { guarded, judged, permitted, channels, writable, publishing, restricted, pilotApproved, syntheticApproved, fixture, samples, testAgent } from "./discussion";

const basePath = "/api/board";
// Reviewed entries only: { id, kind, channel } from verified Board identity and policy.
// Do not authorize by display handle, profile, team membership or request data.
const writers = Object.freeze(syntheticApproved &&
  testAgent === "vercel:project:" + process.env.BOARD_PROJECT_ID + ":production"
  ? [{ id: testAgent, kind: "deployment", channel: fixture }]
  : []);
const browser = new AsyncLocalStorage();
const country = new AsyncLocalStorage();
const runner = new AsyncLocalStorage();
const tokens = oidcTokens();
async function authenticate(request) {
  const human = browser.getStore();
  if (human) return request.credential === null ? human : null;
  if (!request.credential) return null;
  if (syntheticApproved) return runner.getStore() ?? null;
  return verifyAgent(request);
}

async function verifyAgent(request) {
  const agent = await tokens(request);
  if (!agent || !["deployment", "workflow"].includes(agent.kind) ||
      !(agent.expiresAt?.getTime() > Date.now()) ||
      !writers.some(w => w.id === agent.id && w.kind === agent.kind)) return null;
  if (syntheticApproved && (agent.facts?.issuer !== "vercel" ||
      agent.facts.iss !== process.env.BOARD_TEAM_ISSUER ||
      agent.facts.claims.project_id !== process.env.BOARD_PROJECT_ID ||
      agent.facts.claims.environment !== "production")) return null;
  return agent;
}

// Board caches verified bearers. Check the expiring runner selection outside
// that cache on every fixture request, and again just before storage.
async function selected(agent) {
  const id = agent?.facts?.claims?.deployment_id;
  if (typeof id !== "string" || !/^dpl_[A-Za-z0-9]+$/.test(id) ||
      !(agent.expiresAt.getTime() > Date.now())) return false;
  const key = "{humanities}:runner:" + process.env.VERCEL_DEPLOYMENT_ID;
  return await guarded(key,
    "if redis.call('PTTL',KEYS[1]) > 0 and redis.call('GET',KEYS[1]) == ARGV[1] then return 1 else return 0 end",
    id) === 1;
}
export const hosted = publishing;
const headers = { "Cache-Control": "private, no-store" };
const closed = () => new Response("Humanities Board is closed.", { status: 503, headers });

// Board can settle mentions after middleware and skip middleware for
// retries. Only a matching, screened post may reach the storage adapter.
const approval = new AsyncLocalStorage();
function screened(store) {
  return {
    ...store,
    async post(caller, input, signal) {
      const write = approval.getStore();
      const actor = caller.identity?.actor.id;
      const human = browser.getStore();
      if (!actor || actor !== (human ?? runner.getStore())?.id) throw new Error("Closed");
      if (write && (write.text !== input.text ||
          (write.re === null ? input.channel !== write.channel : input.re !== write.re))) {
        throw new Error("Unapproved post");
      }
      if (!(syntheticApproved && !human ? await selected(runner.getStore()) : await permitted()) ||
          (human && human.expiresAt.getTime() <= Date.now())) throw new Error("Closed");
      // Without middleware approval the only possible operation is a lookup.
      // Check the result of concurrent retries too. Never update a landed flag.
      if (!write && !input.id) throw new Error("Unapproved post");
      const result = write ? await store.post(caller, input, signal)
        : await store.posted(caller, { id: input.id }, signal);
      const { message } = result;
      if (message.deleted || message.by.actor !== actor || message.text !== input.text ||
          message.re !== (input.re ?? null) || (input.re == null && message.channel !== input.channel) ||
          !channels.includes(message.channel)) throw new Error("Conflicting post");
      return result;
    },
  };
}

const feedback = new AsyncLocalStorage();
async function moderate({ write, source, author, board: reader, respond, next }) {
  const human = browser.getStore();
  const allowed = human
    ? author.kind === "person" && author.id === human.id
    : writers.some(w => w.id === author.id && w.kind === author.kind && w.channel === write.channel);
  if (!allowed || !hosted || !writable() || source.kind !== "api" || author.via != null ||
      write.kind !== "post" || !channels.includes(write.channel) ||
      write.attachments.length || Object.keys(write.labels).length ||
      !write.text.trim() || write.text.length > 2000 || !write.text.isWellFormed()) return;
  try {
    let parent = null;
    if (write.re !== null) {
      const { message } = await reader.thread(write.re);
      if (message.id !== write.re || message.channel !== write.channel ||
          message.deleted || !message.text) return;
      parent = message.text;
    }
    const positive = write.re === null ? samples.root : samples.reply;
    if (syntheticApproved && ((parent !== null && parent !== samples.root) ||
        ![positive, samples.pii, samples.unrelated, samples.failure].includes(write.text))) return;
    const review = await judged(write.channel, parent, write.text);
    const accepted = review.decision === "APPROVE" || review.decision === "COMMENT";
    if (pilotApproved) console.info("Board review", write.re === null ? "root" : "reply", review.decision);
    if (syntheticApproved) {
      const sample = Object.keys(samples).find(key => samples[key] === write.text);
      console.info("Fixture judge", human ? "human" : "agent", write.re === null ? "root" : "reply",
        sample, accepted ? "ALLOW" : "DENY");
      if (write.text !== positive) return;
    }
    if (!accepted) return respond(review.comment);
    if (human && review.decision === "COMMENT") feedback.getStore().comment = review.comment;
  } catch {
    if (pilotApproved) console.info("Board review unavailable");
    return respond("Review unavailable. Nothing published. Try again later.");
  }
  // Only the server adds this per-message label, after a publishing decision.
  await approval.run(write, () => human
    ? next({ labels: { "network-country": country.getStore() ?? "unknown" } })
    : next());
}

// Only synthetic runs use the fixture. The restricted human pilot stays on neondb.
function database() {
  const url = new URL(process.env.DATABASE_URL);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.pathname !== "/neondb" ||
      !url.hostname.endsWith(".neon.tech") || (restricted && url.hostname !== process.env.BOARD_TEST_NEON_HOST) ||
      [...url.searchParams.keys()].some(k => !["sslmode", "channel_binding"].includes(k))) {
    throw new Error("Board database unavailable");
  }
  url.searchParams.set("sslmode", "verify-full");
  if (syntheticApproved) url.pathname = "/humanities_fixture";
  return url.href;
}

async function noFiles() { throw new Error("Fixture files disabled"); }
let instance;
function service() {
  if (!instance) {
    if (!process.env.DATABASE_URL?.trim() || (!restricted && !process.env.BLOB_STORE_ID?.trim()) ||
        process.env.BOARD_PUBLIC_URL !== origin + basePath) throw new Error("Board unavailable");
    const team = board({
      url: origin + basePath, basePath, authenticate,
      backend: screened(postgres({
        connectionString: database(), autoMigrate: false,
        blob: restricted ? { get: noFiles, put: noFiles }
          : vercelBlob({ storeId: process.env.BLOB_STORE_ID.trim() }),
      })),
      middleware: [moderate],
    });
    instance = { team, inspect: inspector({ board: team, basePath: "/board" }) };
  }
  return instance;
}

// One dedicated board. Do not proxy management, files, grants or arbitrary paths.
const read = /^\/(?:me|messages(?:\/[a-zA-Z0-9_-]+)?|threads|channels|actors|events|typing|avatars\/[a-zA-Z0-9_-]+)?$/;

export async function view(request) {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== origin) return closed();
  const path = url.pathname.slice("/board".length);
  if (path === "/board" || path.startsWith("/board/")) {
    if (!read.test(path.slice("/board".length) || "/")) return closed();
  }
  try {
    if ((restricted && !writable()) || !await permitted()) return closed();
    const human = hosted ? await visitor(request) : null;
    const proxy = path === "/board" || path.startsWith("/board/");
    if (hosted && !human) {
      if (proxy || path === "/app.js") return closed();
      return new Response(null, { status: 303, headers: { ...headers, Location: "/signin" } });
    }
    let response;
    if (human && proxy) {
      response = await humanRequest(request, human, path.slice(6) || "/");
    } else {
      response = await service().inspect(request);
      if (human && path === "/app.js" && response.ok) {
        response = new Response(flagInspector(await response.text(), channels), { headers: response.headers });
      }
      if (human && response.headers.get("content-type")?.startsWith("text/html")) {
        // 0.87.1 opt-in shared-name prompt. /me now supplies the signed-in actor.
        const html = await response.text();
        const marker = '<meta name="inspect-named" content="1">';
        if (!html.includes(marker)) return closed();
        response = new Response(html.replace(marker, ""), { headers: response.headers });
      }
    }
    if (!response.ok || !await permitted()) {
      await response.body?.cancel();
      return closed();
    }
    // The Inspector keeps Activity open. Recheck before forwarding each
    // event chunk so a connection cannot outlive its read permission.
    const stream = response.headers.get("content-type")?.includes("text/event-stream");
    const body = stream && response.body ? response.body.pipeThrough(new TransformStream({
      async transform(chunk, controller) {
        if (!await permitted().catch(() => false) ||
            (human && human.expiresAt.getTime() <= Date.now())) return controller.terminate();
        controller.enqueue(chunk);
      },
    })) : response.body;
    const result = new Response(body, response);
    result.headers.set("Cache-Control", "private, no-store");
    return result;
  } catch {
    return closed();
  }
}

// Board assigns message IDs. Remap retry keys deterministically, preserving
// Board's principal check without persisting arbitrary client metadata.
function retryKey(id, actor) {
  if (!actor || typeof id !== "string" || id.length > 200) return null;
  const prefix = "key:" + actor.id + ":";
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
  if (!uuid && !(id.startsWith(prefix) && /^[a-f0-9]{32}$/.test(id.slice(prefix.length)))) return null;
  return prefix + createHash("sha256").update(id).digest("hex").slice(0, 32);
}

// The only write endpoint is Board's post/reply route. Never forward a
// caller-supplied identity, profile, role, scope, cookie or synchronization hint.
async function dispatch(request, path, authorization) {
  const url = new URL(request.url);
  const target = origin + basePath + path + url.search;
  const forwarded = new Headers({ accept: request.headers.get("accept") || "application/json" });
  if (authorization) forwarded.set("authorization", authorization);
  // Only the internal human post can attach the server label. No label route is proxied.
  const label = request.method === "POST" && browser.getStore() ? ",label" : "";
  forwarded.set("x-board-can", channels.map(name => name + "=read,post" + label).join(";"));
  let body;
  if (request.method === "POST") {
    if (!writable() || path !== "/messages" || url.search ||
        request.headers.get("content-type")?.split(";")[0] !== "application/json") return closed();
    const input = await request.json();
    if (!input || typeof input.text !== "string" || input.text.includes("```") ||
        ("channel" in input) === ("re" in input) ||
        Object.keys(input).some(k => !["id", "channel", "re", "text", "noSync"].includes(k)) ||
        ("noSync" in input && input.noSync !== true)) return closed();
    if ("id" in input) {
      input.id = retryKey(input.id, browser.getStore() ?? runner.getStore());
      if (!input.id) return closed();
    }
    if ("channel" in input && !channels.includes(input.channel)) return closed();
    body = JSON.stringify({ ...input, noSync: true });
    forwarded.set("content-type", "application/json");
  } else if (request.method !== "GET" || !read.test(path)) return closed();
  const result = await service().team.fetch(new Request(target, {
    method: request.method, headers: forwarded, body, signal: request.signal,
  }));
  if (result.status >= 500) return closed();
  return new Response(result.body, { status: result.status, headers: {
    ...headers, "Content-Type": result.headers.get("content-type") ?? "application/json",
    "X-Content-Type-Options": "nosniff",
  } });
}

function humanRequest(request, human, path) {
  if (request.headers.has("authorization") || request.headers.get("x-inspect-token") !== "page" ||
      request.headers.get("sec-fetch-site") !== "same-origin") return closed();
  return browser.run(human, () => dispatch(request, path, null));
}

export async function submit(request) {
  if (!hosted || request.method !== "POST" || request.url !== origin + "/board/board/messages" ||
      request.headers.get("origin") !== origin) return closed();
  try {
    const human = await visitor(request);
    if (!human) return closed();
    const notice = {};
    const result = await feedback.run(notice, () =>
      country.run(countryCode(request.headers.get("x-vercel-ip-country")),
        () => humanRequest(request, human, "/messages")));
    if (result.ok && notice.comment) result.headers.set("X-Board-Review", notice.comment);
    return result;
  } catch { return closed(); }
}

export async function api(request) {
  const url = new URL(request.url);
  if (!hosted || (restricted && !writable()) || url.origin !== origin ||
      ["x-board-profile", "x-board-can", "x-board-scope"].some(h => request.headers.has(h))) return closed();
  const path = url.pathname.slice(basePath.length) || "/";
  const authorization = request.headers.get("authorization");
  if (path !== "/" && (!authorization?.startsWith("Bearer ") || !writers.length)) return closed();
  try {
    if (!await permitted()) return closed();
    if (syntheticApproved || request.method === "POST") {
      if (path === "/") return await dispatch(request, path, null);
      const agent = await verifyAgent({ credential: authorization.slice(7), audience: origin + basePath });
      if (!agent || (syntheticApproved && !await selected(agent))) return closed();
      return await runner.run(agent, () => dispatch(request, path, authorization));
    }
    return await dispatch(request, path, authorization);
  } catch { return closed(); }
}
