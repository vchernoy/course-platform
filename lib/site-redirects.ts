import fs from "node:fs";
import { customerOfSite } from "@/lib/content-roots";
import { SIGNED_OUT_SITE_VIEWER, sitePageView } from "@/lib/site-access";
import { listSiteSlugs, loadSite, sitePageFilePath, type SiteMeta } from "@/lib/sites";

/** Hears what a build leaves out: the site whose site.yaml asks for it, and why. */
export type SkipReport = (site: string, why: string) => void;

/** Both source and target are parsed as safe slugs by validateSiteContent. Throws when it may not be followed. */
export function resolveSiteRedirect(siteSlug: string, site: SiteMeta, page: string, nowMs = Date.now()) {
  if (!site.redirects || !Object.hasOwn(site.redirects, page)) return null;
  const [target, slug] = site.redirects[page]!.split("/") as [string, string];
  const owner = customerOfSite(siteSlug);
  // The same words for a site that isn't there and one of another customer (lib/build-site-mounts.ts).
  if (!owner || owner !== customerOfSite(target)) {
    throw new Error(`this customer has no site "${target}" (content/sites/${target}/site.yaml)`);
  }
  if (fs.existsSync(sitePageFilePath(siteSlug, page))) throw new Error(`the page "${page}" still exists`);
  let dest: SiteMeta;
  try {
    dest = loadSite(target);
  } catch (e) {
    throw new Error(`site "${target}" can't be loaded: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (dest.mount || (dest.redirects && Object.hasOwn(dest.redirects, slug))) {
    throw new Error(`${target}/${slug} moves on to another address: name the last one, in a site that isn't mounted`);
  }
  if (!fs.existsSync(sitePageFilePath(target, slug)) ||
      !sitePageView(dest, slug, SIGNED_OUT_SITE_VIEWER, nowMs)?.indexable) {
    throw new Error(`${target}/${slug} doesn't exist or isn't open to everyone (a draft, scheduled, private, unlisted or members' page)`);
  }
  return { siteSlug: target, page: slug, site: dest };
}

/**
 * One site's redirects. One that may not be followed (to a page that isn't public now, of another
 * customer, or that redirects again) is left out and `skip` hears about it: the old address answers
 * 404 until a build with the mistake fixed. It never stops the build, because the same build makes
 * paid enrollments go live.
 */
export function siteRedirectsFor(siteSlug: string, site: SiteMeta, skip?: SkipReport) {
  return Object.entries(site.redirects ?? {}).flatMap(([page, to]) => {
    try {
      const dest = resolveSiteRedirect(siteSlug, site, page)!;
      return [{ source: `/s/${siteSlug}/${page}`, destination: `/s/${dest.siteSlug}/${dest.page}` }];
    } catch (e) {
      skip?.(siteSlug, `${page} doesn't redirect to ${to}, because ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  });
}

/** Every site's redirects, for the build. */
export function buildSiteRedirects(skip?: SkipReport) {
  return listSiteSlugs().flatMap((slug) => siteRedirectsFor(slug, loadSite(slug), skip));
}
