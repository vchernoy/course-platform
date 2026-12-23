import { NextResponse, type NextRequest } from "next/server";
import { previewActiveBlock } from "@/lib/admin-preview-active";

/** Room for the largest calculator (128 KiB, lib/active-limits.ts) however JSON writes its characters. */
const MAX_BODY_BYTES = 1024 * 1024;

/**
 * POST { page, source, selection } → one calculator for the admin editor's preview as you type
 * (lib/admin-preview-active.ts does every check). A route and not a server action: Next.js runs the
 * actions of a page one after another, so a preview without an answer would hold up "Save draft".
 * Outside the middleware's protected routes, so that someone who was signed out gets a refusal to
 * read instead of a 404.
 *
 * Same-origin only and JSON only, exactly like /api/video-link.
 */
export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) return new NextResponse("Forbidden", { status: 403 });
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return new NextResponse("Forbidden", { status: 403 });
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return new NextResponse("Unsupported Media Type", { status: 415 });
  }
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return new NextResponse("Payload too large", { status: 413 });
  const answer = await previewActiveBlock(await request.json().catch(() => null));
  return NextResponse.json(answer, { headers: { "Cache-Control": "no-store" } });
}
