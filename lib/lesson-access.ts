import { getCurrentUserEmail, hasPaidAccessGrant, loadOfferingForViewer } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { findLessonMeta } from "@/lib/offerings";
import type { ViewerLesson, ViewerOffering } from "@/lib/offering-release";
import { viewerRecordings } from "@/lib/recordings";
import { isSafeSlug } from "@/lib/slug";
import { loadStudentsForCustomer, todayUtc } from "@/lib/students";

/**
 * What the lesson route and the video-link renewal (lib/video-link-actions.ts) both check after the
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
