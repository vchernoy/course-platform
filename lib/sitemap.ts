import { outsideCanonical } from "@/lib/site-canonical";
import { publicSitePath } from "@/lib/site-mount";
import { effectiveOfferingVisibility, isPublicOfferingLanding, listOfferingSlugs, loadOffering, type OfferingMeta } from "@/lib/offerings";
import { sitePageView } from "@/lib/site-access";
import { listSiteSlugs, loadSite, sitePageSlugsOnDisk, type SiteMeta } from "@/lib/sites";

/**
 * The paths search engines may index (app/sitemap.ts): the home page, public course pages
 * (`/p/<slug>`) and every site page a signed-out visitor can read that isn't `noindex`, the same
 * rule as the pages' own robots tag (lib/site-access.ts `indexable`), except pages that name a copy
 * elsewhere as the main one (`canonical`).
 */
export function indexablePaths(
  sources: {
    offerings: { slug: string; meta: OfferingMeta }[];
    sites: { slug: string; meta: SiteMeta; pages: string[] }[];
  },
  nowMs: number
): string[] {
  const out = ["/"];
  for (const { slug, meta } of sources.offerings) {
    if (isPublicOfferingLanding(meta, nowMs) && effectiveOfferingVisibility(meta) === "public") out.push(`/p/${slug}`);
  }
  for (const { slug, meta, pages } of sources.sites) {
    for (const page of pages) {
      const view = sitePageView(meta, page, { isTeam: false }, nowMs);
      if (view?.indexable && !outsideCanonical(slug, page, meta)) out.push(publicSitePath(slug, page));
    }
  }
  return out;
}

/** The content as deployed; an invalid offering or site is left out, as on the home page. */
export function deployedIndexablePaths(nowMs: number): string[] {
  const offerings: { slug: string; meta: OfferingMeta }[] = [];
  const sites: { slug: string; meta: SiteMeta; pages: string[] }[] = [];
  for (const slug of safe(listOfferingSlugs)) {
    try {
      offerings.push({ slug, meta: loadOffering(slug) });
    } catch {
      /* skip */
    }
  }
  for (const slug of safe(listSiteSlugs)) {
    try {
      sites.push({ slug, meta: loadSite(slug), pages: sitePageSlugsOnDisk(slug) });
    } catch {
      /* skip */
    }
  }
  return indexablePaths({ offerings, sites }, nowMs);
}

function safe(list: () => string[]): string[] {
  try {
    return list();
  } catch {
    return [];
  }
}
