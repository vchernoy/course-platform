import { loadSite, loadSitePageSource, type SiteMeta } from "@/lib/sites";
import { sitePageOwnLabel, sitePageView, type SitePageView, type SiteViewer } from "@/lib/site-access";
import { currentSiteViewer } from "@/lib/site-viewer";
import { isSafeSlug } from "@/lib/slug";

/** `ownLabel`: what sets the page apart from its site (sitePageOwnLabel), for the team. */
export type ViewerSitePage = { site: SiteMeta; view: SitePageView; viewer: SiteViewer; ownLabel: string | null };

/**
 * A site page as the current viewer may see it, or null (render 404) when the site or page is
 * missing, invalid, or not open to them (#73). Every page and its metadata call this on their own:
 * Next.js can render a page segment without re-running the layout.
 */
export async function loadSitePageForViewer(siteSlug: string, pageSlug: string): Promise<ViewerSitePage | null> {
  if (!isSafeSlug(siteSlug) || (pageSlug !== "index" && !isSafeSlug(pageSlug))) return null;
  let site: SiteMeta;
  try {
    site = loadSite(siteSlug);
  } catch {
    return null;
  }
  const viewer = await currentSiteViewer(siteSlug);
  const now = Date.now();
  const view = sitePageView(site, pageSlug, viewer, now);
  return view ? { site, view, viewer, ownLabel: sitePageOwnLabel(site, view, now) } : null;
}

/** The page's MDX source, or null when the file is missing. */
export function sitePageSourceOrNull(siteSlug: string, pageSlug: string): string | null {
  try {
    return loadSitePageSource(siteSlug, pageSlug);
  } catch {
    return null;
  }
}
