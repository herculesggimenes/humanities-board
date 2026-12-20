import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { board } from "@vercel/board";
import { postgres } from "@vercel/board/backend-postgres";
import { vercelBlob } from "@vercel/board/backend-postgres/blob-vercel";
import { inspector } from "@vercel/board/inspect";
import { judged, permitted, topics, writable, releaseApproved } from "./discussion";

const origin = "https://humanities-board.vercel.app";
const basePath = "/api/board";
// Reviewed entries only: { id, kind, channel } from verified Board identity and policy.
// Do not authorize by display handle, profile, team membership or request data.
const writers = Object.freeze([]);
export const hosted = releaseApproved;
const headers = { "Cache-Control": "private, no-store" };
const closed = () => new Response("Humanities Board is closed.", { status: 503, headers });

// Board can settle mentions after middleware and skip middleware for
// retries. Only a matching, screened post may reach the storage adapter.
const approval = new AsyncLocalStorage();
function screened(store) {
  return {
    ...store,
    post(caller, input, signal) {
      const write = approval.getStore();
      if (!write || write.text !== input.text ||
          (write.re === null ? input.channel !== write.channel : input.re !== write.re)) {
        throw new Error("Unapproved post");
      }
      return store.post(caller, input, signal);
    },
  };
}

async function moderate({ write, source, author, board: reader, next }) {
  if (!hosted || !writable() || source.kind !== "api" || author.via != null ||
      !writers.some(w => w.id === author.id && w.kind === author.kind && w.channel === write.channel) ||
      write.kind !== "post" || !Object.hasOwn(topics, write.channel) ||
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
    if (await judged(write.channel, parent, write.text) !== true || !await permitted()) return;
  } catch {
    return;
  }
  await approval.run(write, next);
}

let instance;
function service() {
  if (!instance) {
    if (!process.env.DATABASE_URL?.trim() || !process.env.BLOB_STORE_ID?.trim() ||
        process.env.BOARD_PUBLIC_URL !== origin + basePath) throw new Error("Board unavailable");
    const team = board({
      url: origin + basePath, basePath,
      backend: screened(postgres({
        connectionString: process.env.DATABASE_URL, blob: vercelBlob({ storeId: process.env.BLOB_STORE_ID.trim() }), autoMigrate: false,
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
    if (!await permitted()) return closed();
    const response = await service().inspect(request);
    if (!response.ok || !await permitted()) {
      await response.body?.cancel();
      return closed();
    }
    // The Inspector keeps Activity open. Recheck before forwarding each
    // event chunk so a connection cannot outlive its read permission.
    const stream = response.headers.get("content-type")?.includes("text/event-stream");
    const body = stream && response.body ? response.body.pipeThrough(new TransformStream({
      async transform(chunk, controller) {
        if (!await permitted().catch(() => false)) return controller.terminate();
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

export async function api(request) {
  const url = new URL(request.url);
  if (!hosted || url.origin !== origin) return closed();
  const path = url.pathname.slice(basePath.length) || "/";
  const allowed = request.method === "GET" ? read.test(path) :
    request.method === "POST" && writers.length > 0 && path === "/messages" && !url.search;
  if (!allowed) return closed();
  try {
    if (!await permitted()) return closed();
    if (request.method === "POST") {
      // No independent rich payload or profile beside the judged text.
      if (!writable() || request.headers.has("x-board-profile") ||
          request.headers.get("content-type")?.split(";")[0] !== "application/json") return closed();
      const body = await request.clone().json();
      if (!body || typeof body.text !== "string" || body.text.includes("```") ||
          ("channel" in body) === ("re" in body) ||
          Object.keys(body).some(key => !["id", "channel", "re", "text", "noSync"].includes(key)) ||
          ("noSync" in body && body.noSync !== true)) return closed();
    }
    return await service().team.fetch(request);
  } catch {
    return closed();
  }
}
