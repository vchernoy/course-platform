import { announcementsForViewer, loadOfferingAnnouncements } from "@/lib/announcements";
import { assetUsesOf, offeringAssetIndex, siteAssetIndex, type AssetUse } from "@/lib/asset-index";
import { canEditOffering, loadOfferingForViewer } from "@/lib/authz";
import { currentLiveSession } from "@/lib/live-sessions-load";
import { logDevWarning, logProdDiagnostic } from "@/lib/logger";
import type { ViewerOffering } from "@/lib/offering-release";
import { findLessonMeta } from "@/lib/offerings";
import type { SiteViewer } from "@/lib/site-access";
import { sitePageViewFor } from "@/lib/site-page-load";
import { currentSiteViewer } from "@/lib/site-viewer";
import type { SiteMeta } from "@/lib/sites";

/**
 * Per-file access for the asset routes (lib/asset-index.ts says which lessons and pages use a file).
 *
 * - A file **used by lessons or pages** is served only to someone who can see at least one of them
 *   right now, decided by the same functions the lesson and site page routes use
 *   (loadOfferingForViewer + findLessonMeta; sitePageViewFor: release dates, drafts, visibility,
 *   sharedWith, groups). The team (owners and editors, the site's team) sees everything.
 * - A file **used by none of them** (or also named in offering-wide or site-wide settings) keeps the
 *   route's own rule: course access, or the site's.
 * - When the index **can't be built**, only the team is served (fail closed); a coarse diagnostic
 *   is logged, with no email or path.
 *
 * The routes answer a refusal here exactly like a missing file (404), so a URL never tells whether
 * a file of a page someone can't see exists.
 */

function indexFailed(scope: "offering-assets" | "site-assets", err: unknown): void {
  logDevWarning(`${scope}:index`, err);
  logProdDiagnostic(scope, "index_failed");
}

/** Whether a viewer who sees the offering as `offering` (loadOfferingForViewer) sees this use now. */
function offeringUseVisible(offeringSlug: string, offering: ViewerOffering, canEdit: boolean, use: AssetUse): boolean {
  switch (use.kind) {
    case "lesson":
      // The lesson page answers 404 unless the viewer's offering lists the page (#48).
      return findLessonMeta(offering, use.lesson) !== null;
    case "live-note": {
      // Shown on the module's first page the viewer has, while the live session hasn't ended.
      const mod = offering.modules.find((m) => m.slug === use.module);
      if (!mod || mod.lessons.length === 0) return false;
      try {
        return currentLiveSession(offeringSlug, use.module) !== null;
      } catch {
        return false;
      }
    }
    case "announcement":
      try {
        return announcementsForViewer(loadOfferingAnnouncements(offeringSlug), { showUnreleased: canEdit }).some((a) => a.id === use.id);
      } catch {
        return false;
      }
    case "page":
      return false;
  }
}

/**
 * Whether the current viewer may fetch this file of the offering. The caller has already checked
 * course access (canViewOffering) and that `filePath` is a safe, existing file under its assets/.
 */
export async function offeringAssetAllowed(offeringSlug: string, filePath: string, email: string | undefined): Promise<boolean> {
  let found: ReturnType<typeof assetUsesOf>;
  try {
    found = assetUsesOf(offeringAssetIndex(offeringSlug), filePath);
  } catch (err) {
    indexFailed("offering-assets", err);
    return canEditOffering(email, offeringSlug);
  }
  if (!found.restricted) return true;
  let offering: ViewerOffering;
  let canEdit: boolean;
  try {
    // The lesson page's own view: students get open pages only; owners and editors all of them
    // (unless viewing as a student).
    ({ offering, canEdit } = await loadOfferingForViewer(offeringSlug));
  } catch {
    return false;
  }
  if (canEdit) return true;
  return found.uses.some((use) => offeringUseVisible(offeringSlug, offering, canEdit, use));
}

function sitePagesVisible(siteSlug: string, site: SiteMeta, uses: AssetUse[], viewer: SiteViewer, nowMs: number): boolean {
  return uses.some((use) => {
    if (use.kind !== "page") return false;
    const hit = sitePageViewFor(siteSlug, site, use.page, viewer, nowMs);
    // A locked page (#47) shows its title and first paragraph only, never its content.
    return hit !== null && !hit.view.locked;
  });
}

/**
 * How to serve this file of the site to the current viewer: `public` (anyone may fetch it, so the
 * CDN may cache it), `private` (this viewer only) or null (answer 404). The caller has already
 * applied the site's own rule (siteAssetAccess); `sitePublic` is its verdict for an anonymous visitor.
 */
export async function siteAssetServing(
  siteSlug: string,
  site: SiteMeta,
  filePath: string,
  sitePublic: boolean,
  nowMs: number
): Promise<"public" | "private" | null> {
  let found: ReturnType<typeof assetUsesOf>;
  try {
    found = assetUsesOf(siteAssetIndex(siteSlug), filePath);
  } catch (err) {
    indexFailed("site-assets", err);
    return (await currentSiteViewer(siteSlug)).isTeam ? "private" : null;
  }
  if (!found.restricted) return sitePublic ? "public" : "private";
  // A page an anonymous visitor can read: the file is as public as the site.
  if (sitePagesVisible(siteSlug, site, found.uses, { isTeam: false }, nowMs)) return sitePublic ? "public" : "private";
  const viewer = await currentSiteViewer(siteSlug);
  if (viewer.isTeam) return "private";
  return sitePagesVisible(siteSlug, site, found.uses, viewer, nowMs) ? "private" : null;
}
