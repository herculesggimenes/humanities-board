import { channel } from "./fixture";

// No principal approved. This list cannot be populated by a request or deployment variable.
const readers = Object.freeze([]);

export async function configuration() {
  const audience = process.env.BOARD_PUBLIC_URL;
  const issuer = process.env.BOARD_TEAM_ISSUER;
  const ownerId = process.env.BOARD_OWNER_ID;
  const projectId = process.env.BOARD_PROJECT_ID;

  if (process.env.VERCEL_ENV !== "production" ||
      !/^https:\/\/oidc\.vercel\.com\/[A-Za-z0-9_-]+$/.test(issuer ?? "") ||
      !/^team_[A-Za-z0-9]+$/.test(ownerId ?? "") ||
      !/^prj_[A-Za-z0-9]+$/.test(projectId ?? "")) return null;

  try {
    const url = new URL(audience);
    if (url.protocol !== "https:" || audience !== `${url.origin}/api/board`) return null;
    const { verifyVercelOidcToken } = await import("@vercel/oidc");
    if (typeof verifyVercelOidcToken !== "function") return null;
    return { audience, issuer, ownerId, projectId, verifyVercelOidcToken };
  } catch {
    return null;
  }
}

export async function authorize(request, config) {
  if (!readers.length) return { status: 503 };
  const match = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(request.headers.get("authorization") ?? "");
  if (!match) return { status: 401 };

  const { issuer, audience, projectId, ownerId, verifyVercelOidcToken } = config;
  try {
    const { payload } = await verifyVercelOidcToken(match[1], {
      issuer, audience, projectId, ownerId,
      environment: "production",
      requiredClaims: ["exp", "sub"],
    });
    // Reject ambiguous audiences and delegated subjects pending identity review.
    if (payload.aud !== audience || typeof payload.sub !== "string" ||
        !payload.sub.trim() || Object.hasOwn(payload, "external_sub")) return { status: 403 };

    const allowed = readers.some(reader =>
      reader.issuer === payload.iss &&
      reader.ownerId === payload.owner_id &&
      reader.projectId === payload.project_id &&
      reader.environment === payload.environment &&
      reader.subject === payload.sub
    );
    if (!allowed) return { status: 403 };

    // Only an allowlisted production deployment can have this unprofiled view.
    // Board's display ID is shared across workloads. Never authorize by it.
    const handle = payload.project;
    if (typeof handle !== "string" || !/^[A-Za-z0-9._-]{1,100}$/.test(handle) ||
        !Number.isSafeInteger(payload.exp) || payload.exp * 1000 <= Date.now()) {
      return { status: 403 };
    }
    const principal = `vercel:project:${payload.project_id}:${payload.environment}`;
    return {
      status: 200,
      me: {
        actor: principal,
        principal,
        kind: "deployment",
        handle,
        name: handle,
        avatar: null,
        profile: null,
        expiresAt: new Date(payload.exp * 1000).toISOString(),
        can: { [channel]: ["read"] },
      },
    };
  } catch {
    // Includes key retrieval failures. Never return token or verifier diagnostics.
    return { status: 401 };
  }
}
