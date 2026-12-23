import { NextResponse, type NextRequest } from "next/server";
import { finishRecordingUpload, recordingUploads, startRecordingUpload } from "@/lib/recording-upload";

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
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const answer =
    body.op === "start" ? await startRecordingUpload(body.offering, body.slot)
    : body.op === "finish" ? await finishRecordingUpload(body.ticket)
    : body.op === "list" ? await recordingUploads(body.offering)
    : { status: 400, result: { ok: false, error: "Unknown request." } };
  return NextResponse.json(answer.result, { status: answer.status, headers: { "Cache-Control": "no-store" } });
}
