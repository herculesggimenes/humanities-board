import { channel } from "./fixture";

// All matching Production workloads, including retained deployments.
// Immutable fixture only. Never reuse for real data or publishing.
const startsAt = 1797726678000; // Absolute UTC milliseconds. Both values require source review.
const cutoff = 1797727578000;

function fixtureOpen(now) {
  return channel === "research-test" && Number.isSafeInteger(startsAt) &&
    Number.isSafeInteger(cutoff) && startsAt > 0 && cutoff > startsAt &&
    cutoff - startsAt <= 15 * 60_000 && startsAt <= now && now < cutoff;
}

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
  if (!fixtureOpen(Date.now()) ||
      config.audience !== "https://humanities-board.vercel.app/api/board") return { status: 503 };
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

    const team = new URL(issuer).pathname.slice(1);
    const subject = `owner:${team}:project:humanities-board:environment:production`;
    const handle = payload.project;
    const now = Date.now();
    if (!fixtureOpen(now)) return { status: 503 };
    if (payload.iss !== issuer || payload.owner_id !== ownerId || payload.project_id !== projectId ||
        payload.environment !== "production" || payload.sub !== subject || handle !== "humanities-board" ||
        !Number.isSafeInteger(payload.exp) || payload.exp * 1000 <= now) {
      return { status: 403 };
    }
    const principal = `vercel:project:${payload.project_id}:${payload.environment}`;
    return {
      status: 200,
      signedDeployment: typeof payload.deployment_id === "string" &&
        /^dpl_[A-Za-z0-9]+$/.test(payload.deployment_id),
      me: {
        actor: principal,
        principal,
        kind: "deployment",
        handle,
        name: handle,
        avatar: null,
        profile: null,
        expiresAt: new Date(Math.min(payload.exp * 1000, cutoff)).toISOString(),
        can: { [channel]: ["read"] },
      },
    };
  } catch {
    // Includes key retrieval failures. Never return token or verifier diagnostics.
    return { status: 401 };
  }
}
