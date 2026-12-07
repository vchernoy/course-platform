import { getCurrentUserEmail, hasPaidAccessGrant, loadOfferingForViewer } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { currentLiveSession } from "@/lib/live-sessions-load";
import { findLessonMeta, findLessonModule, loadLessonSource } from "@/lib/offerings";
import type { OfferingVideoMap } from "@/lib/offering-videos";
import type { ViewerLesson, ViewerOffering } from "@/lib/offering-release";
import { viewerRecordings } from "@/lib/recordings";
import { isSafeSlug } from "@/lib/slug";
import { loadStudentsForCustomer, todayUtc } from "@/lib/students";

/**
 * What the lesson route and the video-link renewal (lib/video-link-renew.ts) both check after the
 * offering access check (canViewOffering / requireOfferingAccess): the page is one this viewer may
 * see now (students get only released pages, #48), and the viewer's recordings window (#37).
 * Shared so the renewal can never be more permissive than the page that rendered the player.
 */
export type ViewerLessonHit = {
  offering: ViewerOffering;
  canEdit: boolean;
  lesson: ViewerLesson & { moduleSlug: string };
};

/** The lesson as the current viewer may see it, or null (unknown, unreleased for them, or unsafe). */
export async function viewerLesson(offeringSlug: string, lessonSlug: string): Promise<ViewerLessonHit | null> {
  if (!isSafeSlug(offeringSlug) || !isSafeSlug(lessonSlug)) return null;
  let offering: ViewerOffering;
  let canEdit: boolean;
  try {
    ({ offering, canEdit } = await loadOfferingForViewer(offeringSlug));
  } catch {
    return null;
  }
  const hit = findLessonMeta(offering, lessonSlug) as (ViewerLesson & { moduleSlug: string }) | null;
  if (!hit || !isSafeSlug(hit.moduleSlug)) return null;
  return { offering, canEdit, lesson: hit };
}

/**
 * The module's recording (offering.yaml `modules[].video`), shown at the top of the module's first
 * page once videos.yaml has the entry.
 */
export function moduleRecordingAssetId(offering: ViewerOffering, lessonSlug: string, videos: OfferingVideoMap): string | undefined {
  const where = findLessonModule(offering, lessonSlug);
  const id = where?.isFirstPage ? where.module.video : undefined;
  return id && Object.hasOwn(videos, id) ? id : undefined;
}

/** The live session that leads the module's first page until it ends (#60), or null. */
export function lessonLiveSession(offeringSlug: string, offering: ViewerOffering, lessonSlug: string) {
  const where = findLessonModule(offering, lessonSlug);
  return where?.isFirstPage ? currentLiveSession(offeringSlug, where.module.slug) : null;
}

/** The optional `<lesson folder>/live.mdx` shown with a live session, or null. */
export function lessonLiveNoteSource(offeringSlug: string, moduleSlug: string): string | null {
  try {
    return loadLessonSource(offeringSlug, moduleSlug, "live");
  } catch {
    return null;
  }
}

/** The current viewer's recordings window for this offering (lib/recordings.ts); undefined: not limited. */
export async function viewerLessonRecordings(
  offeringSlug: string,
  offering: ViewerOffering,
  canEdit: boolean
): Promise<{ until: string | null; open: boolean } | undefined> {
  const customer = customerOfOffering(offeringSlug);
  if (!customer) return undefined;
  return viewerRecordings(await getCurrentUserEmail(), offering, loadStudentsForCustomer(customer), offeringSlug, {
    canEdit,
    today: todayUtc(),
    justPaid: await hasPaidAccessGrant(offeringSlug),
  });
}
