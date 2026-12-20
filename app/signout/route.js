import { NextResponse } from "next/server";
import { guarded } from "../discussion";
import { origin, sessionKey } from "../visitor";
import { traced } from "../agent-trace";

export const POST = traced("auth.signout", async request => {
  const headers = { "Cache-Control": "private, no-store" };
  if (request.url !== origin + "/signout" || request.headers.get("origin") !== origin ||
      request.headers.get("sec-fetch-site") !== "same-origin" ||
      request.headers.get("x-inspect-token") !== "page" || request.headers.has("authorization")) {
    return new Response(null, { status: 403, headers });
  }
  const sid = request.cookies.get("__Host-board")?.value;
  try {
    if (/^[a-f0-9]{64}$/.test(sid ?? "")) {
      await guarded(sessionKey(sid), "return redis.call('DEL',KEYS[1])");
    }
  } catch {
    return new Response(null, { status: 503, headers });
  }
  const result = new NextResponse(null, { status: 204, headers });
  for (const name of ["__Host-board", "__Host-login"]) {
    result.cookies.set(name, "", { path: "/", httpOnly: true, secure: true, sameSite: "strict", maxAge: 0 });
  }
  return result;
});
