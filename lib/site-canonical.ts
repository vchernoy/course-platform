import { platformOrigin } from "@/lib/brand";
import { logicalRequestPath, publicSitePath, siteAlternates } from "@/lib/site-mount";
import { loadSite, type SiteMeta } from "@/lib/sites";

/**
 * The page's `canonical` (#47) when it names another address than the page's own: that copy is the
 * one for search engines, so the page leaves our sitemap. The page's own public address, written
 * out, changes nothing.
 */
export function outsideCanonical(siteSlug: string, pageSlug: string, site: SiteMeta): string | undefined {
  const canonical = site.pages?.[pageSlug]?.canonical;
  if (!canonical) return undefined;
  const own = new URL(platformOrigin() + publicSitePath(siteSlug, pageSlug));
  return new URL(canonical).href === own.href ? undefined : canonical;
}

/**
 * The canonical link of a public page and its language editions (hreflang). Editions are offered only
 * between pages that are the main copy: search engines ignore a pair with one that points elsewhere.
 */
export function siteSearchLinks(siteSlug: string, pageSlug: string, site: SiteMeta) {
  const outside = outsideCanonical(siteSlug, pageSlug, site);
  if (outside) return { canonical: outside };
  const own = siteAlternates(siteSlug, pageSlug);
  const others = Object.values(own.languages ?? {}).filter((path) => path !== own.canonical);
  return others.some(pointsElsewhere) ? { canonical: own.canonical } : own;
}

/** Whether the page at this public path has an outside canonical. */
function pointsElsewhere(path: string): boolean {
  const [, , site, page = "index"] = logicalRequestPath(path).split("/");
  try {
    return outsideCanonical(site!, page, loadSite(site!)) !== undefined;
  } catch {
    return false;
  }
}
