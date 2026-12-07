"use server";

import { auth } from "@clerk/nextjs/server";
import { canViewOffering, getCurrentUserEmail } from "@/lib/authz";
import { customerBunnyEmbed } from "@/lib/bunny-scope";
import { isValidBunnyLibraryId, isValidBunnyVideoId } from "@/lib/bunny-stream";
import { customerOfOffering } from "@/lib/content-roots";
import { viewerLesson, viewerLessonRecordings } from "@/lib/lesson-access";
import { logProdDiagnostic } from "@/lib/logger";
import { loadOfferingVideos, type OfferingVideoMap } from "@/lib/offering-videos";
import { isLimitedVideo, recordingClosedMessage } from "@/lib/recordings";
import { isSafeSlug } from "@/lib/slug";
import { VIDEO_LINK_MESSAGES, type RenewVideoLinkInput, type RenewVideoLinkResult } from "@/lib/video-link";

const deny = (message: string, code: string): RenewVideoLinkResult => {
  // Coarse codes only: no emails, user ids or video ids in logs.
  logProdDiagnostic("video-link", code);
  return { ok: false, message };
};

/**
 * A fresh signed Bunny embed link for a video on an open lesson page (components/mdx/RenewingBunnyPlayer.tsx),
 * before the page's link expires. Re-checks everything the lesson render checked:
 *
 * - signed in (Clerk) and may view the offering now (canViewOffering, as requireOfferingAccess);
 * - the lesson is one this viewer may see now (lib/lesson-access.ts, shared with the lesson route);
 * - the asset is a Bunny row of that offering's videos.yaml (the browser names only the asset id,
 *   never a library or video id);
 * - the library is in the offering customer's `bunnyLibraries`, and a signing key is set;
 * - a limited video is still within the viewer's recordings date (#37).
 *
 * A server action: Next.js accepts it only as a same-origin POST (it compares Origin with the host),
 * like the other actions lesson pages call (lib/progress-actions.ts, lib/self-test-actions.ts).
 */
export async function renewVideoLinkAction(input: RenewVideoLinkInput): Promise<RenewVideoLinkResult> {
  const { offering, lesson, assetId } = input ?? ({} as RenewVideoLinkInput);
  if (!isSafeSlug(offering) || !isSafeSlug(lesson) || typeof assetId !== "string" || assetId === "" || assetId.length > 200) {
    return deny(VIDEO_LINK_MESSAGES.notFound, "bad_request");
  }
  const { userId } = await auth();
  if (!userId) return deny(VIDEO_LINK_MESSAGES.signedOut, "signed_out");
  if (!(await canViewOffering(await getCurrentUserEmail(), offering))) return deny(VIDEO_LINK_MESSAGES.forbidden, "forbidden");

  const viewer = await viewerLesson(offering, lesson);
  if (!viewer) return deny(VIDEO_LINK_MESSAGES.notFound, "lesson_not_found");

  let videos: OfferingVideoMap;
  try {
    videos = loadOfferingVideos(offering);
  } catch {
    return deny(VIDEO_LINK_MESSAGES.notFound, "videos_unreadable");
  }
  const row = Object.hasOwn(videos, assetId) ? videos[assetId] : undefined;
  if (!row || row.provider !== "bunny") return deny(VIDEO_LINK_MESSAGES.notFound, "video_not_found");
  const libraryId = String(row.libraryId ?? "").trim();
  const videoId = String(row.videoId ?? "").trim().toLowerCase();
  if (!isValidBunnyLibraryId(libraryId) || !isValidBunnyVideoId(videoId)) return deny(VIDEO_LINK_MESSAGES.notFound, "video_invalid");

  const recordings = await viewerLessonRecordings(offering, viewer.offering, viewer.canEdit);
  if (recordings && !recordings.open && isLimitedVideo(row)) return deny(recordingClosedMessage(recordings.until), "recording_closed");

  const embed = customerBunnyEmbed(libraryId, videoId, customerOfOffering(offering));
  if (!embed.inScope) return deny(VIDEO_LINK_MESSAGES.unavailable, "bunny_library_not_in_scope");
  if (!embed.signed || embed.expires === undefined) return deny(VIDEO_LINK_MESSAGES.unavailable, "bunny_unsigned_embed");
  return { ok: true, src: embed.src, expires: embed.expires, serverNowMs: Date.now() };
}
