import { failure, submit, webPosting, webSource } from "../../discussion";

export const runtime = "nodejs";

// Optional shared web access for the entire protected audience. No individual identity.
export async function POST(request) {
  const origin = "https://humanities-board.vercel.app";
  if (!webPosting() || request.url !== origin + "/api/discuss" ||
      request.headers.get("host") !== "humanities-board.vercel.app" ||
      request.headers.get("origin") !== origin ||
      request.headers.get("sec-fetch-site") !== "same-origin") {
    return failure(403, "closed", "Web posting is closed.");
  }
  const response = await submit(request, webSource);
  if (!response.ok) return response;
  return new Response(null, { status: 204, headers: { "Cache-Control": "private, no-store" } });
}
