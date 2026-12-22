import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { oidcTokens } from "@vercel/board/access";
import { decodeJwt } from "jose";
import { consumeReply, messageId, older, page, stillAuthorized, windowScope } from "./agent-turn";
import { origin, visitor } from "./visitor";
import { countryCode, flagInspector } from "./country";
import { board } from "@vercel/board";
import { postgres } from "@vercel/board/backend-postgres";
import { vercelBlob } from "@vercel/board/backend-postgres/blob-vercel";
import { inspector } from "@vercel/board/inspect";
import { full, overrides, reserve, usage } from "./quota.mjs";
import { guarded, judged, permitted, channels, writable, publishing, restricted, pilotApproved, syntheticApproved, samples, judgeIdentity } from "./discussion";

const basePath = "/api/board";
// Same project Production only. The expiring deployment selection is also mandatory.
const agents = publishing && pilotApproved;
const browser = new AsyncLocalStorage();
const country = new AsyncLocalStorage();
const submission = new AsyncLocalStorage();
const runner = new AsyncLocalStorage();
const intent = new AsyncLocalStorage();
const tokens = oidcTokens();
async function authenticate(request) {
  const human = browser.getStore();
  if (human) return request.credential === null ? human : null;
  return request.credential && pilotApproved && publishing ? runner.getStore() ?? null : null;
}

async function verifyAgent(request) {
  const expected = judgeIdentity();
  if (!pilotApproved || !publishing || !expected) return null;
  const agent = await tokens(request);
  if (agent?.kind !== "deployment" || agent.facts?.issuer !== "vercel" ||
      agent.id !== "vercel:project:" + expected.projectId + ":production") return null;
  // Board verified this exact JWT. Its filtered facts omit aud and can omit other claims.
  const claims = decodeJwt(request.credential);
  if (claims.iss !== expected.issuer || claims.aud !== request.audience ||
      claims.sub !== expected.subject || Object.hasOwn(claims, "external_sub") ||
      claims.owner_id !== expected.ownerId || claims.project_id !== expected.projectId ||
      claims.environment !== "production" || claims.project !== "humanities-board" ||
      !Number.isSafeInteger(claims.exp) || claims.exp * 1000 <= Date.now() ||
      typeof claims.deployment_id !== "string" ||
      claims.deployment_id !== process.env.VERCEL_DEPLOYMENT_ID ||
      claims.deployment_id !== agent.facts.claims.deployment_id) return null;
  return agent;
}

// Board caches verified bearers. Check the expiring runner selection outside
// that cache on every agent request, and again just before storage.
async function selected(agent, scope) {
  const id = agent?.facts?.claims?.deployment_id;
  if (typeof id !== "string" || !/^dpl_[A-Za-z0-9]+$/.test(id) ||
      !(agent.expiresAt.getTime() > Date.now())) return false;
  return id === process.env.VERCEL_DEPLOYMENT_ID && (await windowScope())?.value === scope.value;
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
      const turn = intent.getStore();
      if (!human && (!turn || !write || write.channel !== turn.channel || write.re !== turn.root ||
          input.re !== turn.target || input.text !== turn.text || input.id !== retryKey(turn.id, runner.getStore()))) {
        throw new Error("Unapproved target");
      }
      if (write && (write.text !== input.text ||
          (write.re === null ? input.channel !== write.channel : input.re !== (turn?.target ?? write.re)))) {
        throw new Error("Unapproved post");
      }
      const active = human
        ? (await visitor(submission.getStore()))?.id === human.id
        : await selected(runner.getStore(), turn.scope) && await stillAuthorized(turn);
      if (!active ||
          (human ?? runner.getStore()).expiresAt.getTime() <= Date.now()) throw new Error("Closed");
      // Without middleware approval the only possible operation is a lookup.
      // Check the result of concurrent retries too. Never update a landed flag.
      if (!write && !input.id) throw new Error("Unapproved post");
      const save = () => write ? store.post(caller, input, signal)
        : store.posted(caller, { id: input.id }, signal);
      const result = await save();
      const { message } = result;
      if (message.deleted || message.by.actor !== actor || message.text !== input.text ||
          message.re !== (turn?.root ?? input.re ?? null) ||
          (turn && (message.channel !== turn.channel ||
            message.replyTo !== (turn.target === turn.root ? null : turn.target))) ||
          (input.re == null && message.channel !== input.channel) ||
          !channels.includes(message.channel)) throw new Error("Conflicting post");
      return result;
    },
  };
}

const feedback = new AsyncLocalStorage();
async function moderate({ write, source, author, board: reader, respond, next }) {
  const human = browser.getStore();
  const turn = intent.getStore();
  const allowed = human
    ? author.kind === "person" && author.id === human.id
    : agents && author.kind === "deployment" && author.id === runner.getStore()?.id &&
      turn && write.channel === turn.channel && write.re === turn.root && write.text === turn.text;
  if (!allowed || !hosted || !writable() || source.kind !== "api" || author.via != null ||
      write.kind !== "post" || !channels.includes(write.channel) ||
      write.attachments.length || Object.keys(write.labels).length ||
      !write.text.trim() || write.text.length > 2000 || !write.text.isWellFormed()) return;
  try {
    let parent = null;
    let recentReplies = [];
    if (write.re !== null) {
      const range = turn ? { after: turn.after, limit: page } : { limit: 3 };
      const { message, replies } = await reader.thread(write.re, range);
      if (message.id !== write.re || message.channel !== write.channel ||
          message.deleted || !message.text) return;
      parent = message.text;
      let context = replies;
      if (turn && turn.target !== turn.root) {
        const at = replies.findIndex(r => r.id === turn.target && !r.deleted &&
          r.channel === turn.channel && r.re === turn.root && r.text);
        if (at < 0) return;
        context = replies.slice(0, at + 1);
      }
      recentReplies = context.slice(-3)
        .filter(r => !r.deleted && r.channel === write.channel && r.re === write.re && typeof r.text === "string")
        .map(r => r.text.slice(0, 2000));
    }
    const positive = write.re === null ? samples.root : samples.reply;
    if (syntheticApproved && ((parent !== null && parent !== samples.root) ||
        ![positive, samples.pii, samples.unrelated, samples.failure].includes(write.text))) return;
    const review = await judged(write.channel, parent, write.text, recentReplies);
    const accepted = review.decision === "APPROVE" || review.decision === "COMMENT";
    if (pilotApproved) console.info("Board review", write.re === null ? "root" : "reply", review.decision);
    if (syntheticApproved) {
      const sample = Object.keys(samples).find(key => samples[key] === write.text);
      console.info("Fixture judge", human ? "human" : "agent", write.re === null ? "root" : "reply",
        sample, accepted ? "ALLOW" : "DENY");
      if (write.text !== positive) return;
    }
    feedback.getStore().review = review;
    if (!accepted) return respond(review.comment);
    // A replay resolved by Board before moderation consumes no new slot.
    // Do not refund an ambiguous storage failure that may already have committed.
    const principal = human?.id ?? runner.getStore()?.id;
    if (!principal || principal !== author.id) return;
    const slot = await guarded([usage(principal), overrides], reserve, principal);
    if (slot === 0) return respond(full);
    if (slot !== 1) throw new Error("Quota unavailable");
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
    if (!read.test(path.slice("/board".length) || "/")) return new Response(null, { status: 404, headers });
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
    if (human && /^\/(inbox|tasks|settings)(?:\/|$)/.test(path)) {
      return new Response(null, { status: 303, headers: { ...headers, Location: "/board/activity" } });
    }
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
        const session = await visitor(request).catch(() => null);
        if (!session || session.id !== human?.id || human.expiresAt.getTime() <= Date.now()) {
          return controller.terminate();
        }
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
async function dispatch(request, path, authorization, scope) {
  const url = new URL(request.url);
  const target = origin + basePath + path + url.search;
  const forwarded = new Headers({ accept: request.headers.get("accept") || "application/json" });
  if (authorization) forwarded.set("authorization", authorization);
  // Only the internal human post can attach the server label. No label route is proxied.
  const label = request.method === "POST" && browser.getStore() ? ",label" : "";
  let turn;
  forwarded.set("x-board-can", authorization
    ? scope.names.map(name => name + "=read").join(";")
    : channels.map(name => name + "=read,post" + label).join(";"));
  let body;
  let action;
  if (request.method === "POST") {
    if (!writable() || path !== "/messages" || url.search ||
        request.headers.get("content-type")?.split(";")[0] !== "application/json") return closed();
    const input = await request.json();
    if (!input || typeof input.text !== "string" || input.text.includes("```") ||
        ("channel" in input) === ("re" in input) ||
        Object.keys(input).some(k => !["id", "channel", "re", "text", "noSync"].includes(k)) ||
        ("noSync" in input && input.noSync !== true)) return closed();
    if (authorization) {
      if (!input.text.trim() || input.text.length > 2000 || !input.text.isWellFormed()) return closed();
      // Board 0.87.1 converts --idempotency-key to key:<principal>:<hash>.
      // Check that namespace, but use the claimed server nonce for storage.
      const agent = runner.getStore();
      if (!retryKey(input.id, agent) || !input.id.startsWith("key:" + agent.id + ":")) return closed();
      turn = await consumeReply(scope, input);
      if (!turn) return closed();
      input.id = turn.id;
      forwarded.set("x-board-can", turn.channel + "=read,post");
    }
    if ("id" in input) {
      input.id = retryKey(input.id, browser.getStore() ?? runner.getStore());
      if (!input.id) return closed();
    }
    if ("channel" in input && !channels.includes(input.channel)) return closed();
    action = "re" in input ? "reply" : "post";
    body = JSON.stringify({ ...input, noSync: true });
    forwarded.set("content-type", "application/json");
  } else if (request.method !== "GET" || !read.test(path)) return closed();
  const send = () => service().team.fetch(new Request(target, {
    method: request.method, headers: forwarded, body, signal: request.signal,
  }));
  if (authorization && action) {
    const notice = {};
    return feedback.run(notice, async () => {
      const response = await intent.run(turn, send);
      if (response.status >= 500) return closed();
      const data = await response.json();
      // The stock client consumes message and drops other success fields.
      // Annotate only this author's response. A replay has no fresh review.
      if (response.ok && notice.review) data.message.review = notice.review;
      if (response.status === 422 && data.error?.code === "dropped" && notice.review &&
          data.error.message === notice.review.comment) data.error.review = notice.review;
      return Response.json(data, { status: response.status, headers });
    });
  }
  const result = await send();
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
        () => submission.run(request, () => humanRequest(request, human, "/messages"))));
    if (result.ok && notice.review?.comment) result.headers.set("X-Board-Review", notice.review.comment);
    return result;
  } catch { return closed(); }
}

export async function api(request) {
  const url = new URL(request.url);
  if (!hosted || (restricted && !writable()) || url.origin !== origin ||
      ["x-board-profile", "x-board-can", "x-board-scope"].some(h => request.headers.has(h))) return closed();
  if (url.pathname !== basePath && !url.pathname.startsWith(basePath + "/")) return closed();
  const path = url.pathname.slice(basePath.length) || "/";
  const authorization = request.headers.get("authorization");
  const probe = request.method === "GET" && path === "/me" && !url.search;
  const reply = request.method === "POST" && path === "/messages" && !url.search;
  if (path !== "/" && (!agents || !authorization?.startsWith("Bearer "))) return closed();
  try {
    if (!await permitted()) return closed();
    if (path === "/") return await dispatch(request, path, null);
    const agent = await verifyAgent({ credential: authorization.slice(7), audience: origin + basePath });
    if (!agent) return closed();
    const scope = await windowScope();
    if (!scope || !await selected(agent, scope)) return closed();
    const send = () => runner.run(agent, () => dispatch(request, path, authorization, scope));
    if (probe || reply) return await send();
    if (request.method !== "GET") return closed();
    // Stock CLI checks channel existence on an empty page. Return only scoped names.
    if (path === "/channels" && url.search === "?limit=500") {
      return Response.json({ channels: scope.names.map(path => ({ path })), next: null }, { headers });
    }
    const channel = url.searchParams.get("channel");
    const before = url.searchParams.get("before");
    const after = url.searchParams.get("after");
    const root = path.slice("/messages/".length);
    const listing = path === "/threads" && scope.names.includes(channel) &&
      (before === null || older(before)) &&
      url.search === "?channel=" + channel + (before ? "&before=" + before : "") + "&limit=" + page;
    const thread = path.startsWith("/messages/") && messageId(root) && messageId(after) &&
      url.search === "?after=" + after + "&limit=" + page;
    if (!listing && !thread) return closed();
    const response = await send();
    if (!response.ok) return closed();
    const data = await response.json();
    if (!await selected(agent, scope)) return closed();
    // No author, country, attachments, labels, schedules or other metadata.
    function project(m, name, parent) {
      if (!scope.names.includes(name) || m.channel !== name || m.re !== parent || !messageId(m.id) ||
          m.deleted || typeof m.text !== "string" || !m.text.trim() || m.text.length > 2000 ||
          !(m.replyTo === null || (parent && messageId(m.replyTo)))) throw new Error("Invalid page");
      return { id: m.id, channel: name, text: m.text, re: parent, replyTo: m.replyTo };
    }
    if (listing) {
      if (!Array.isArray(data.threads) || data.threads.length > page ||
          !(data.older === null || older(data.older))) return closed();
      const threads = data.threads.map(t => ({ message: project(t.message, channel, null) }));
      return Response.json({ threads, older: data.older }, { headers });
    }
    if (data.message.id !== root || !Array.isArray(data.replies) || data.replies.length > page) return closed();
    const message = project(data.message, data.message.channel, null);
    const replies = data.replies.map(r => project(r, message.channel, root));
    return Response.json({ message, replies }, { headers });
  } catch { return closed(); }
}
