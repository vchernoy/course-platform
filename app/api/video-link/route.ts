import { NextResponse, type NextRequest } from "next/server";
import { readSmallJson } from "@/lib/small-json-body";
import { renewVideoLink } from "@/lib/video-link-renew";

/** Three slugs of at most 120 characters (lib/slug.ts) are under 500 bytes of JSON; the rest is room to spare. */
const MAX_BODY_BYTES = 4 * 1024;

/**
 * POST { offering, lesson, assetId } → a fresh signed Bunny link for a video on an open lesson page
 * (lib/video-link-renew.ts does every check). Outside the middleware's protected routes on purpose:
 * a signed-out browser gets a JSON "sign in again" answer instead of the middleware's 404, and the
 * Clerk check happens here.
 *
 * Same-origin only, like the other POST routes here (Origin must match when sent), plus: a
 * cross-site Sec-Fetch-Site is refused, and the body must be JSON (application/json can't be sent
 * cross-site without a CORS preflight, which this route never approves). The size is checked before
 * the sign-in, so the limit holds for everyone.
 */
export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) return new NextResponse("Forbidden", { status: 403 });
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return new NextResponse("Forbidden", { status: 403 });
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return new NextResponse("Unsupported Media Type", { status: 415 });
  }
  const sent = await readSmallJson(request, MAX_BODY_BYTES);
  if (sent.tooLarge) return new NextResponse("Payload too large", { status: 413 });
  const { status, result } = await renewVideoLink(sent.body);
  return NextResponse.json(result, { status, headers: { "Cache-Control": "no-store" } });
}
