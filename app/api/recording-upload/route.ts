import { NextResponse, type NextRequest } from "next/server";
import { readSmallJson } from "@/lib/small-json-body";
import { finishRecordingUpload, recordingUploads, startRecordingUpload } from "@/lib/recording-upload";

/** A ticket is at most 2,000 ASCII characters (lib/recording-ticket.ts); slugs are shorter. */
const MAX_BODY_BYTES = 4 * 1024;

/**
 * POST { op: "start" | "finish" | "list", … }: uploading a recording from the course's admin page
 * (lib/recording-upload.ts does every check; the file itself goes from the browser to Bunny).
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
  const sent = await readSmallJson(request, MAX_BODY_BYTES);
  if (sent.tooLarge) return new NextResponse("Payload too large", { status: 413 });
  const body = (sent.body ?? {}) as Record<string, unknown>;
  const answer =
    body.op === "start" ? await startRecordingUpload(body.offering, body.slot)
    : body.op === "finish" ? await finishRecordingUpload(body.ticket)
    : body.op === "list" ? await recordingUploads(body.offering)
    : { status: 400, result: { ok: false, error: "Unknown request." } };
  return NextResponse.json(answer.result, { status: answer.status, headers: { "Cache-Control": "no-store" } });
}
