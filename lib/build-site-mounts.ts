import { customerOfSite } from "@/lib/content-roots";
import { sitePageView, SIGNED_OUT_SITE_VIEWER } from "@/lib/site-access";
import { logicalSitePath, mountedPageSlug, type SiteLanguages } from "@/lib/site-mount";
import { listSiteSlugs, loadSite, sitePageLanguage, sitePageSlugsOnDisk, type SiteMeta } from "@/lib/sites";

/**
 * A public URL is an exact alias of an existing public page. Never publish draft or private names.
 *
 * A mistake in how a site is mounted throws. A parent whose own site.yaml can't be loaded doesn't:
 * that is a content problem of another site, and the same build makes paid enrollments go live. Its
 * sections are then not published, since nothing says any more that the parent is public. The mounted
 * site stays at its own address (`/s/<site>`, with its own access rules), `skip` hears about it, and
 * `moved` leads the section's addresses there, so shared links keep working until the next build.
 */
export function buildSiteMounts(now = Date.now(), skip?: (site: string, why: string) => void) {
  const languages: SiteLanguages = {};
  const routes: Record<string, string> = {};
  const moved: Record<string, string> = {};
  const sections = new Set<string>();
  for (const site of listSiteSlugs()) {
    const meta = loadSite(site);
    if (!meta.mount) continue;
    const [parent, section] = meta.mount.split("/") as [string, string];
    const customer = customerOfSite(site);
    const open = (m: SiteMeta, p: string) => sitePageView(m, p, SIGNED_OUT_SITE_VIEWER, now)?.indexable;
    let host: SiteMeta;
    try {
      host = loadSite(parent);
    } catch (e) {
      // Only a parent of the same customer: nobody may answer at another customer's address.
      if (!customer || customerOfSite(parent) !== customer) throw e;
      skip?.(site, `not published at /s/${meta.mount}, because site "${parent}" can't be loaded: ${e instanceof Error ? e.message : String(e)}`);
      for (const page of sitePageSlugsOnDisk(site)) {
        if (open(meta, page)) moved[logicalSitePath(meta.mount, mountedPageSlug(page, meta))] ??= logicalSitePath(site, page);
      }
      continue;
    }
    if (!customer || customerOfSite(parent) !== customer || host.mount || !open(host, "index")) {
      throw new Error(`${site}: mount requires a public, unmounted parent site of the same customer`);
    }
    const hostPages = sitePageSlugsOnDisk(parent);
    if (sections.has(meta.mount) || hostPages.includes(section) || (host.redirects && Object.hasOwn(host.redirects, section))) {
      throw new Error(`${site}: mount collides with another route`);
    }
    sections.add(meta.mount);
    const pages = sitePageSlugsOnDisk(site);
    for (const page of Object.keys(meta.mountPages ?? {})) {
      if (!pages.includes(page)) throw new Error(`${site}: mountPages references missing page ${page}`);
    }
    const names = new Set<string>();
    for (const page of pages) {
      const name = mountedPageSlug(page, meta);
      if (name === "opengraph-image" || names.has(name)) throw new Error(`${site}: colliding or reserved mounted page ${name}`);
      names.add(name);
      if (open(meta, page)) routes[logicalSitePath(site, page)] = logicalSitePath(meta.mount, name);
    }
    if (!Object.values(routes).includes(logicalSitePath(meta.mount))) throw new Error(`${site}: mount requires a public home page`);
    for (const page of meta.mountTranslations ?? []) {
      const translated = routes[logicalSitePath(site, page)];
      const slug = mountedPageSlug(page, meta);
      const original = logicalSitePath(parent, slug);
      const from = sitePageLanguage(host, slug);
      const to = sitePageLanguage(meta, page);
      if (!translated || !hostPages.includes(slug) || !open(host, slug) || from === to || languages[original]) {
        throw new Error(`${site}: mountTranslations requires two distinct public language editions for ${page}`);
      }
      languages[original] = languages[translated] = { [from]: original, [to]: translated };
    }
  }
  return { routes, languages, moved };
}
