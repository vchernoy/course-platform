import fs from "node:fs";
import { customerOfSite } from "@/lib/content-roots";
import { SIGNED_OUT_SITE_VIEWER, sitePageView } from "@/lib/site-access";
import { listSiteSlugs, loadSite, sitePageFilePath, type SiteMeta } from "@/lib/sites";

/** Both source and target are parsed as safe slugs by validateSiteContent. */
export function resolveSiteRedirect(siteSlug: string, site: SiteMeta, page: string) {
  if (!site.redirects || !Object.hasOwn(site.redirects, page)) return null;
  const [target, slug] = site.redirects[page]!.split("/") as [string, string];
  const owner = customerOfSite(siteSlug);
  if (!owner || owner !== customerOfSite(target)) throw new Error("Page redirects must stay within one customer");
  if (fs.existsSync(sitePageFilePath(siteSlug, page))) throw new Error(`Redirect shadows existing page: ${page}`);
  const dest = loadSite(target);
  if (dest.mount || (dest.redirects && Object.hasOwn(dest.redirects, slug))) throw new Error("Chained page redirects are not supported");
  if (!fs.existsSync(sitePageFilePath(target, slug)) ||
      !sitePageView(dest, slug, SIGNED_OUT_SITE_VIEWER, Date.now())?.indexable) {
    throw new Error(`Redirect requires an existing public page: ${target}/${slug}`);
  }
  return { siteSlug: target, page: slug, site: dest };
}

export function siteRedirectsFor(siteSlug: string, site: SiteMeta) {
  return Object.keys(site.redirects ?? {}).map((page) => {
    const dest = resolveSiteRedirect(siteSlug, site, page)!;
    return { source: `/s/${siteSlug}/${page}`, destination: `/s/${dest.siteSlug}/${dest.page}` };
  });
}

export function buildSiteRedirects() {
  return listSiteSlugs().flatMap((slug) => siteRedirectsFor(slug, loadSite(slug)));
}
