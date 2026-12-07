import { NextResponse, type NextRequest } from "next/server";
import { renewVideoLink } from "@/lib/video-link-renew";

/**
 * POST { offering, lesson, assetId } → a fresh signed Bunny link for a video on an open lesson page
 * (lib/video-link-renew.ts does every check). Outside the middleware's protected routes on purpose:
 * a signed-out browser gets a JSON "sign in again" answer instead of the middleware's 404, and the
 * Clerk check happens here.
 *
 * Same-origin only, like the other POST routes here (Origin must match when sent), plus: a
 * cross-site Sec-Fetch-Site is refused, and the body must be JSON (application/json can't be sent
 * cross-site without a CORS preflight, which this route never approves).
 */
export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) return new NextResponse("Forbidden", { status: 403 });
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return new NextResponse("Forbidden", { status: 403 });
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return new NextResponse("Unsupported Media Type", { status: 415 });
  }
  const body: unknown = await request.json().catch(() => null);
  const { status, result } = await renewVideoLink(body);
  return NextResponse.json(result, { status, headers: { "Cache-Control": "no-store" } });
}
