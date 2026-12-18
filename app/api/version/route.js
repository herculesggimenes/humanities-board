export const dynamic = "force-dynamic";

export function GET() {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA;
  const environment = process.env.VERCEL_ENV;
  const ready = environment === "production" && /^[a-f0-9]{40}$/.test(sha ?? "");
  return Response.json({ commit: sha ?? null, environment: environment ?? null }, {
    status: ready ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
