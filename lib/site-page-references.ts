/**
 * What a site page's create, delete or hide in the admin (lib/admin-site-page-crud.ts) would break
 * outside the page's own menu entry and settings: other pages' addresses, redirects, language
 * pairs and courses. A build leaves out most of what breaks this way (lib/site-redirects.ts,
 * lib/build-site-mounts.ts), so the admin refuses and says what to change first.
 */
import yaml from "yaml";
import { customerOfSite, listCollectionSlugs, readContentFile } from "@/lib/content-roots";
import { loadOffering } from "@/lib/offerings";
import { mountedPageSlug } from "@/lib/site-mount";
import { siteYamlPath, validateSiteContent, type SiteMeta } from "@/lib/sites";

type OtherSite = { slug: string; meta: SiteMeta };

/** The same customer's other sites. One with a broken site.yaml is skipped, as the build does. */
function otherSites(siteSlug: string): OtherSite[] {
  const customer = customerOfSite(siteSlug);
  if (!customer) return [];
  return listCollectionSlugs("sites", customer).flatMap((slug) => {
    if (slug === siteSlug) return [];
    try {
      return [{ slug, meta: validateSiteContent(yaml.parse(readContentFile(siteYamlPath(slug)))) }];
    } catch {
      return [];
    }
  });
}

/** Courses of the same customer whose `salesPage` is this page. One that doesn't load can't be checked. */
function coursesSoldOn(siteSlug: string, pageSlug: string): string[] {
  const customer = customerOfSite(siteSlug);
  if (!customer) return [];
  return listCollectionSlugs("offerings", customer).filter((slug) => {
    try {
      const sp = loadOffering(slug).salesPage;
      return sp?.site === siteSlug && sp.page === pageSlug;
    } catch {
      return false;
    }
  });
}

/** Why this page can't be deleted, or hidden (a sentence for the admin), or null. */
export function siteDeletePageBlocker(siteSlug: string, meta: SiteMeta, pageSlug: string, what: "deleted" | "hidden" = "deleted"): string | null {
  const no = (why: string) => `Page "${pageSlug}" can't be ${what}: ${why}`;
  if (meta.articleNavigation?.index === pageSlug) {
    return no("it is the article library (articleNavigation.index in site.yaml). Choose another library page there first.");
  }
  if (meta.mountPages && Object.hasOwn(meta.mountPages, pageSlug)) {
    return no("it has its own public address (mountPages in site.yaml). Remove or change that entry first.");
  }
  if (meta.mountTranslations?.includes(pageSlug)) {
    return no("it is paired with a page in another language (mountTranslations in site.yaml). Remove it from that list first.");
  }
  for (const { slug, meta: site } of [{ slug: siteSlug, meta }, ...otherSites(siteSlug)]) {
    const from = Object.entries(site.redirects ?? {}).find(([, target]) => target === `${siteSlug}/${pageSlug}`)?.[0];
    if (from !== undefined) {
      return no(`the old address "${slug}/${from}" redirects to it (redirects in the site.yaml of "${slug}"). Change that redirect first.`);
    }
    if (site.mount?.split("/")[0] === siteSlug && site.mountTranslations?.some((p) => mountedPageSlug(p, site) === pageSlug)) {
      return no(`site "${slug}" has its translation (mountTranslations in its site.yaml). Remove it from that list first.`);
    }
  }
  const course = coursesSoldOn(siteSlug, pageSlug)[0];
  if (course !== undefined) return no(`it is the sales page of course "${course}" (salesPage in its offering.yaml). Change that first.`);
  return null;
}

/** Why a page with this new slug can't be created (its address is already in use), or null. */
export function siteCreatePageBlocker(siteSlug: string, meta: SiteMeta, pageSlug: string): string | null {
  const no = (why: string) => `Page "${pageSlug}" can't be created: ${why}`;
  if (meta.redirects && Object.hasOwn(meta.redirects, pageSlug)) {
    return no("its address redirects to another page (redirects in site.yaml). Remove that redirect first.");
  }
  if (meta.mount && (pageSlug === "opengraph-image" || Object.values(meta.mountPages ?? {}).includes(pageSlug))) {
    return no("another page already has this public address (mountPages in site.yaml), or it is reserved. Choose another slug.");
  }
  const section = otherSites(siteSlug).find((s) => s.meta.mount === `${siteSlug}/${pageSlug}`);
  if (section) return no(`site "${section.slug}" is published at this address (mount in its site.yaml). Choose another slug.`);
  return null;
}
