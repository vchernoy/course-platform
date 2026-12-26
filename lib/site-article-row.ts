import { SIGNED_OUT_SITE_VIEWER, sitePageView } from "@/lib/site-access";
import { resolveSiteRedirect } from "@/lib/site-redirects";
import { isSafeSlug } from "@/lib/slug";
import { loadSitePageSource, type SiteMeta } from "@/lib/sites";

type ArticleTarget = { siteSlug: string; site: SiteMeta; page: string };
/** Shared admission boundary for ArticleRow and future public topic discovery. A server-only
 * scope check may narrow public destinations before their source is read. */
export function admitSiteArticleRow(
  siteSlug: string, site: SiteMeta, page: string, nowMs = Date.now(),
  accept?: (target: ArticleTarget) => boolean,
) {
  if (typeof page !== "string" || !isSafeSlug(page)) return null;
  try {
    const target = resolveSiteRedirect(siteSlug, site, page, nowMs) ?? { siteSlug, site, page };
    // Check even a moved article's destination, before reading its source.
    if (!sitePageView(target.site, target.page, SIGNED_OUT_SITE_VIEWER, nowMs)?.indexable) return null;
    if (accept && !accept(target)) return null;
    const source = loadSitePageSource(target.siteSlug, target.page);
    return { ...target, source };
  } catch {
    return null;
  }
}
