// The Inspector is for reading. No parallel web publication path.
export function POST() {
  return new Response(null, { status: 403, headers: { "Cache-Control": "private, no-store" } });
}
