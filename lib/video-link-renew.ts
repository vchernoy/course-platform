import { auth } from "@clerk/nextjs/server";
import { canViewOffering, getCurrentUserEmail } from "@/lib/authz";
import { customerBunnyEmbed } from "@/lib/bunny-scope";
import { isValidBunnyLibraryId, isValidBunnyVideoId } from "@/lib/bunny-stream";
import { customerOfOffering } from "@/lib/content-roots";
import { viewerLesson, viewerLessonRecordings } from "@/lib/lesson-access";
import { lessonVideoAssetIds } from "@/lib/lesson-videos";
import { logProdDiagnostic } from "@/lib/logger";
import { loadOfferingVideos, type OfferingVideoMap } from "@/lib/offering-videos";
import { isLimitedVideo, recordingClosedMessage } from "@/lib/recordings";
import { isSafeSlug } from "@/lib/slug";
import { VIDEO_LINK_MESSAGES, type RenewVideoLinkResult } from "@/lib/video-link";

export type RenewVideoLinkResponse = { status: number; result: RenewVideoLinkResult };

const deny = (status: number, message: string, code: string): RenewVideoLinkResponse => {
  // Coarse codes only: no emails, user ids or video ids in logs.
  logProdDiagnostic("video-link", code);
  return { status, result: { ok: false, message } };
};

/**
 * A fresh signed Bunny embed link for a video on an open lesson page (components/mdx/RenewingBunnyPlayer.tsx
 * via POST /api/video-link), before the page's link expires. Re-checks everything the lesson render
 * checked:
 *
 * - signed in (Clerk) and may view the offering now (canViewOffering, as requireOfferingAccess);
 * - the lesson is one this viewer may see now (lib/lesson-access.ts, shared with the lesson route);
 * - the asset is a video that lesson page renders (lib/lesson-videos.ts), and a Bunny row of the
 *   offering's videos.yaml: the browser names only offering, lesson and asset id, never a library
 *   or video id;
 * - a limited video is still within the viewer's recordings date (#37);
 * - the library is in the offering customer's `bunnyLibraries`, and a signing key is set.
 */
export async function renewVideoLink(input: unknown): Promise<RenewVideoLinkResponse> {
  const { offering, lesson, assetId } = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (typeof offering !== "string" || typeof lesson !== "string" || !isSafeSlug(offering) || !isSafeSlug(lesson)) {
    return deny(400, VIDEO_LINK_MESSAGES.notFound, "bad_request");
  }
  if (typeof assetId !== "string" || !isSafeSlug(assetId)) return deny(400, VIDEO_LINK_MESSAGES.notFound, "bad_request");

  const { userId } = await auth();
  if (!userId) return deny(401, VIDEO_LINK_MESSAGES.signedOut, "signed_out");
  if (!(await canViewOffering(await getCurrentUserEmail(), offering))) return deny(403, VIDEO_LINK_MESSAGES.forbidden, "forbidden");

  const viewer = await viewerLesson(offering, lesson);
  if (!viewer) return deny(404, VIDEO_LINK_MESSAGES.notFound, "lesson_not_found");

  let videos: OfferingVideoMap;
  try {
    videos = loadOfferingVideos(offering);
  } catch {
    return deny(404, VIDEO_LINK_MESSAGES.notFound, "videos_unreadable");
  }
  const row = Object.hasOwn(videos, assetId) ? videos[assetId] : undefined;
  if (!row || row.provider !== "bunny") return deny(404, VIDEO_LINK_MESSAGES.notFound, "video_not_found");
  if (!(await lessonVideoAssetIds(offering, viewer, videos)).has(assetId)) return deny(404, VIDEO_LINK_MESSAGES.notFound, "asset_not_in_lesson");
  const libraryId = String(row.libraryId ?? "").trim();
  const videoId = String(row.videoId ?? "").trim().toLowerCase();
  if (!isValidBunnyLibraryId(libraryId) || !isValidBunnyVideoId(videoId)) return deny(404, VIDEO_LINK_MESSAGES.notFound, "video_invalid");

  const recordings = await viewerLessonRecordings(offering, viewer.offering, viewer.canEdit);
  if (recordings && !recordings.open && isLimitedVideo(row)) return deny(403, recordingClosedMessage(recordings.until), "recording_closed");

  const embed = customerBunnyEmbed(libraryId, videoId, customerOfOffering(offering));
  if (!embed.inScope) return deny(403, VIDEO_LINK_MESSAGES.unavailable, "bunny_library_not_in_scope");
  if (!embed.signed || embed.expires === undefined) return deny(403, VIDEO_LINK_MESSAGES.unavailable, "bunny_unsigned_embed");
  return { status: 200, result: { ok: true, src: embed.src, expires: embed.expires, serverNowMs: Date.now() } };
}
