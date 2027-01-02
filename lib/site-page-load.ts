import { loadSite, loadSitePageSource, type SiteMeta } from "@/lib/sites";
import { sitePageAccess, sitePageOwnLabel, sitePageView, type SitePageView, type SiteViewer } from "@/lib/site-access";
import { customerOfSite } from "@/lib/content-roots";
import { logErrorText } from "@/lib/log-error";
import { emailGroups, loadGroupsForCustomer, type UserGroup } from "@/lib/user-groups";
import { currentSiteViewer } from "@/lib/site-viewer";
import { isSafeSlug } from "@/lib/slug";

/** `ownLabel`: what sets the page apart from its site (sitePageOwnLabel), for the team. */
export type ViewerSitePage = {
  site: SiteMeta;
  view: SitePageView;
  viewer: SiteViewer;
  ownLabel: string | null;
  /** The groups a locked page is for (#47), to tell the reader who may read it. */
  lockedFor?: UserGroup[];
};

/**
 * A site page as the current viewer may see it, or null (render 404) when the site or page is
 * missing, invalid, or not open to them (#73). Every page and its metadata call this on their own:
 * Next.js can render a page segment without re-running the layout. `viewer` defaults to whoever is
 * signed in; the pages cached for every signed-out reader (app/s-anon) pass SIGNED_OUT_SITE_VIEWER.
 */
export async function loadSitePageForViewer(siteSlug: string, pageSlug: string, viewer?: SiteViewer): Promise<ViewerSitePage | null> {
  if (!isSafeSlug(siteSlug) || (pageSlug !== "index" && !isSafeSlug(pageSlug))) return null;
  let site: SiteMeta;
  try {
    site = loadSite(siteSlug);
  } catch {
    return null;
  }
  const now = Date.now();
  const hit = sitePageViewFor(siteSlug, site, pageSlug, viewer ?? (await currentSiteViewer(siteSlug)), now);
  if (!hit) return null;
  return { site, ...hit, ownLabel: sitePageOwnLabel(site, hit.view, now) };
}

/**
 * How this viewer may see one page of a loaded site (sitePageView), with the viewer's user groups
 * looked up when the page is for groups; null when they may not open it. Shared by the page routes
 * (above) and the site asset API (lib/asset-access.ts), so both decide the same way.
 */
export function sitePageViewFor(
  siteSlug: string,
  site: SiteMeta,
  pageSlug: string,
  viewerIn: SiteViewer,
  now: number
): Pick<ViewerSitePage, "view" | "viewer" | "lockedFor"> | null {
  let viewer = viewerIn;
  // Group pages (#47): look up this reader's groups only when the page needs them.
  const access = sitePageAccess(site, pageSlug);
  let lockedFor: UserGroup[] | undefined;
  if (access.kind === "groups") {
    const customer = customerOfSite(siteSlug);
    let groups: ReturnType<typeof loadGroupsForCustomer> = Object.create(null);
    try {
      groups = customer ? loadGroupsForCustomer(customer) : groups;
      const unknown = access.groups.filter((g) => !Object.hasOwn(groups, g));
      if (unknown.length) console.error(`[sites] ${siteSlug}/${pageSlug}: access names unknown groups: ${unknown.join(", ")}`);
      if (viewer.email && !viewer.isTeam && customer) viewer = { ...viewer, groups: emailGroups(customer, viewer.email) };
    } catch (e) {
      // A broken groups.yaml locks the page (never opens it); the team still reads it.
      console.error(`[sites] ${siteSlug}/${pageSlug}: groups: ${logErrorText(e)}`);
    }
    lockedFor = access.groups.flatMap((g) => (Object.hasOwn(groups, g) ? [groups[g]!] : []));
  }
  const view = sitePageView(site, pageSlug, viewer, now);
  if (!view) return null;
  return { view, viewer, ...(view.locked && lockedFor ? { lockedFor } : {}) };
}

/** The page's MDX source, or null when the file is missing. */
export function sitePageSourceOrNull(siteSlug: string, pageSlug: string): string | null {
  try {
    return loadSitePageSource(siteSlug, pageSlug);
  } catch {
    return null;
  }
}
