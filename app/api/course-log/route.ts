import type { NextRequest } from "next/server";
import { reportCourseUse } from "@/lib/course-log-report";
import { readSmallJson } from "@/lib/small-json-body";

/** Three slugs of at most 120 characters (lib/slug.ts), a kind and a number. */
const MAX_BODY_BYTES = 1024;

/**
 * POST { offering, lesson, kind: "video", assetId, seconds } or { offering, lesson, kind: "zoom" }:
 * one line for the signed-in student's course log (lib/course-log-report.ts does every check).
 *
 * The same guards as POST /api/video-link: same-origin only (Origin must match when sent, no
 * cross-site Sec-Fetch-Site), a JSON body, and its size checked before the sign-in. The answer is
 * only a status: the page doesn't wait for it.
 */
export async function POST(request: NextRequest) {
  const answer = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) return answer(403);
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return answer(403);
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return answer(415);
  const sent = await readSmallJson(request, MAX_BODY_BYTES);
  if (sent.tooLarge) return answer(413);
  return answer(await reportCourseUse(sent.body));
}
