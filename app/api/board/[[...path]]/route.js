import { createHash } from "node:crypto";
import { authorize, configuration } from "../auth";
import { channel, listing, thread } from "../fixture";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const base = "/api/board";
const headers = { "Cache-Control": "private, no-store" };

function deny(status, code, message) {
  return Response.json({ error: { code, message } }, {
    status,
    headers: status === 405 ? { ...headers, Allow: "GET" } : headers,
  });
}

function methodDenied() {
  return deny(405, "method_not_allowed", "Only GET is supported.");
}

// Override Next's automatic HEAD and OPTIONS handlers too.
export const HEAD = methodDenied;
export const OPTIONS = methodDenied;
export const POST = methodDenied;
export const PUT = methodDenied;
export const PATCH = methodDenied;
export const DELETE = methodDenied;

// Accept only canonical ASCII fields. Reject duplicates, empty fields, encoded
// aliases and unsupported filters instead of silently broadening a read.
function validQuery(search, listingRequest) {
  const fields = new Map();
  if (search) {
    for (const part of search.slice(1).split("&")) {
      const pair = /^(channel|limit)=([a-z0-9-]+)$/.exec(part);
      if (!pair || fields.has(pair[1])) return false;
      fields.set(pair[1], pair[2]);
    }
  }
  if (listingRequest ? fields.get("channel") !== channel : fields.has("channel")) return false;
  const limit = fields.get("limit");
  // The fixture has exactly one thread and one reply, so every valid limit fits.
  return limit === undefined || (/^[1-9][0-9]{0,2}$/.test(limit) && Number(limit) <= 500);
}

export async function GET(request) {
  const { pathname, search } = new URL(request.url);
  const discovery = pathname === base;
  const identity = pathname === `${base}/me`;
  const list = pathname === `${base}/threads`;
  const detail = pathname === `${base}/messages/101` || pathname === `${base}/messages/102`;
  if (!discovery && !identity && !list && !detail) return deny(404, "not_found", "Unknown Board route.");
  if ((discovery || identity) ? search !== "" : !validQuery(search, list)) {
    return deny(400, "invalid_request", "Unsupported Board query.");
  }
  // Discovery is caller-independent metadata. Never ignore narrowing on a protected read.
  if (!discovery && ["x-board-profile", "x-board-can", "x-board-scope"].some(
    name => request.headers.has(name)
  )) return deny(400, "invalid_request", "Profile and scope overrides are unsupported.");

  const config = await configuration();
  if (!config) return deny(503, "unavailable", "Board unavailable.");
  if (discovery) {
    return Response.json({
      version: "0.80.0",
      url: config.audience,
      audience: config.audience,
      team_id: config.ownerId,
      project_id: config.projectId,
      sync: [],
    }, { headers });
  }

  const { status, me, signedDeployment } = await authorize(request, config);
  if (status === 503) return deny(503, "unavailable", "Board unavailable.");
  if (status === 401) return deny(401, "invalid_token", "Authentication required.");
  if (status !== 200) return deny(403, "forbidden", "Read denied.");
  // Presence at the Function only. Protection can consume headers upstream.
  console.info("fixture", {
    verifiedBearer: true, signedDeployment, identity, list, detail,
    trustedHeader: request.headers.has("x-vercel-trusted-oidc-idp-token"),
    bypassHeader: request.headers.has("x-vercel-protection-bypass"),
  });
  if (request.headers.has("x-vercel-protection-bypass")) return deny(403, "forbidden", "Denied.");
  if (identity && !me) return deny(403, "forbidden", "Identity unavailable.");
  const { VERCEL_DEPLOYMENT_ID: id, VERCEL_GIT_COMMIT_SHA: sha } = process.env;
  if (!/^dpl_[A-Za-z0-9]+$/.test(id ?? "") || !/^[a-f0-9]{40}$/.test(sha ?? ""))
    return deny(503, "unavailable", "Board unavailable.");
  // Correlation only. Never use this unsigned value for authorization.
  const gateA = createHash("sha256").update([id, sha, pathname].join(":")).digest("hex");
  return Response.json({ ...(identity ? me : list ? listing : thread), gateA }, { headers });
}
