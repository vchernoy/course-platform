import fs from "node:fs";
import path from "node:path";
import { contentRoots, customerOfSite } from "@/lib/content-roots";
import { sitePageView, SIGNED_OUT_SITE_VIEWER } from "@/lib/site-access";
import { logicalSitePath, mountedPageSlug, type SiteLanguages } from "@/lib/site-mount";
import { siteRedirectsFor, type SkipReport } from "@/lib/site-redirects";
import { listSiteSlugs, loadSite, sitePageLanguage, sitePageSlugsOnDisk, type SiteMeta } from "@/lib/sites";

const isOpen = (site: SiteMeta, page: string, now: number) => Boolean(sitePageView(site, page, SIGNED_OUT_SITE_VIEWER, now)?.indexable);
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The mounted site's open pages: own address → public address in the parent's section. Throws the
 * reason when the section can't be published; nothing of it may be then.
 */
function mountedRoutes(site: string, meta: SiteMeta, mount: string, now: number): Record<string, string> {
  const [parent, section] = mount.split("/") as [string, string];
  const customer = customerOfSite(site);
  // One message for a site that isn't there and one of another customer: nobody may answer at another
  // customer's address, and authors needn't hear which sites others have.
  if (!customer || customerOfSite(parent) !== customer) {
    throw new Error(`this customer has no site "${parent}" (content/sites/${parent}/site.yaml)`);
  }
  let host: SiteMeta;
  try {
    host = loadSite(parent);
  } catch (e) {
    throw new Error(`site "${parent}" can't be loaded: ${reason(e)}`);
  }
  if (host.mount) throw new Error(`site "${parent}" is itself mounted in another site`);
  if (!isOpen(host, "index", now)) {
    throw new Error(`the home page of site "${parent}" isn't open to everyone (a draft, scheduled, private, unlisted or members' page)`);
  }
  if (parentUses(parent, section)) throw new Error(`site "${parent}" has a page or a redirect named "${section}"`);
  const pages = sitePageSlugsOnDisk(site);
  for (const page of Object.keys(meta.mountPages ?? {})) {
    if (!pages.includes(page)) throw new Error(`mountPages names page "${page}", which doesn't exist`);
  }
  const names = new Set<string>();
  const routes: Record<string, string> = {};
  for (const page of pages) {
    const name = mountedPageSlug(page, meta);
    if (name === "opengraph-image" || names.has(name)) throw new Error(`the page name "${name}" is reserved or used by two pages`);
    names.add(name);
    if (isOpen(meta, page, now)) routes[logicalSitePath(site, page)] = logicalSitePath(mount, name);
  }
  if (!Object.values(routes).includes(logicalSitePath(mount))) {
    throw new Error("the section's home page is missing or isn't open to everyone (a draft, scheduled, private, unlisted or members' page)");
  }
  return routes;
}

/** Whether the parent itself answers, or means to, at this name. Its broken site.yaml redirects nothing. */
function parentUses(parent: string, name: string): boolean {
  if (customerOfSite(parent) === null) return false;
  if (sitePageSlugsOnDisk(parent).includes(name)) return true;
  try {
    return Object.hasOwn(loadSite(parent).redirects ?? {}, name);
  } catch {
    return false;
  }
}

/**
 * Whether the parent's addresses are this customer's. A site whose site.yaml was deleted has no owner
 * any more; its folder still tells. With no folder either, nobody knows: no.
 */
function ownsParent(customer: string | null, parent: string): boolean {
  if (!customer) return false;
  const owner = customerOfSite(parent);
  if (owner) return owner === customer;
  const roots = contentRoots().filter((r) => fs.existsSync(path.join(/*turbopackIgnore: true*/ r.dir, "content", "sites", parent)));
  return roots.length > 0 && roots.every((r) => r.customer === customer);
}

/**
 * A public URL is an exact alias of an existing public page. Never publish draft or private names.
 *
 * A mistake in one site never stops the build, because the same build makes paid enrollments go
 * live. A site that can't be mounted, whatever the reason, is left out as a whole and `skip` hears
 * about it: it stays at its own address (`/s/<site>`, with its own access rules), and `moved` leads
 * the section's addresses there, so shared links keep working until the next build. Only addresses
 * of the same customer that nobody else answers at are led away, and only to pages that are public.
 * A language pair (`mountTranslations`) that doesn't fit is left out alone. `skip` also hears about
 * the published site of two that claim one section.
 */
export function buildSiteMounts(now = Date.now(), skip?: SkipReport) {
  const languages: SiteLanguages = {};
  const routes: Record<string, string> = {};
  const moved: Record<string, string> = {};
  /** Section → the site that has it. */
  const sections = new Map<string, string>();
  const left: { site: string; meta: SiteMeta; mount: string }[] = [];
  for (const site of listSiteSlugs()) {
    const meta = loadSite(site);
    const { mount } = meta;
    if (!mount) continue;
    let pages: Record<string, string>;
    try {
      pages = mountedRoutes(site, meta, mount, now);
      const other = sections.get(mount);
      if (other !== undefined) {
        // Nothing here tells which of them readers know at this address, so the first by name has it,
        // and both hear about it: whoever looks at either site finds the mistake.
        skip?.(other, `published at /s/${mount}, but site "${site}" asks for the same section and is left out: remove one of the two mounts`);
        throw new Error(`site "${other}" is already published there (the first by name has it): remove one of the two mounts`);
      }
    } catch (e) {
      left.push({ site, meta, mount });
      skip?.(site, `not published at /s/${mount}, because ${reason(e)}`);
      continue;
    }
    sections.set(mount, site);
    Object.assign(routes, pages);

    const parent = mount.split("/")[0]!;
    const host = loadSite(parent);
    const hostPages = sitePageSlugsOnDisk(parent);
    for (const page of meta.mountTranslations ?? []) {
      const translated = pages[logicalSitePath(site, page)];
      const slug = mountedPageSlug(page, meta);
      const original = logicalSitePath(parent, slug);
      const from = sitePageLanguage(host, slug);
      const to = sitePageLanguage(meta, page);
      if (!translated || !hostPages.includes(slug) || !isOpen(host, slug, now) || from === to || languages[original]) {
        skip?.(site, `mountTranslations: page "${page}" isn't paired with ${original}, because a pair needs two pages open to everyone, in different languages, and each in no other pair`);
        continue;
      }
      languages[original] = languages[translated] = { [from]: original, [to]: translated };
    }
  }
  // After every section is known: a published one is never led away.
  for (const { site, meta, mount } of left) {
    const [parent, section] = mount.split("/") as [string, string];
    if (sections.has(mount) || !ownsParent(customerOfSite(site), parent)) continue;
    sections.set(mount, site);
    for (const page of sitePageSlugsOnDisk(site)) {
      const from = logicalSitePath(mount, mountedPageSlug(page, meta));
      if (from === logicalSitePath(mount) && parentUses(parent, section)) continue;
      if (isOpen(meta, page, now)) moved[from] ??= logicalSitePath(site, page);
    }
  }
  return { routes, languages, moved };
}

/** What is wrong with this site's `redirects` and `mount` settings, and left out of a build, one line each. */
export function siteAddressProblems(siteSlug: string, site: SiteMeta, now = Date.now()): string[] {
  const problems: string[] = [];
  siteRedirectsFor(siteSlug, site, (_, why) => problems.push(`redirects: ${why}`));
  if (site.mount) {
    buildSiteMounts(now, (skipped, why) => {
      if (skipped === siteSlug) problems.push(why.startsWith("mountTranslations: ") ? why : `mount: ${why}`);
    });
  }
  return problems;
}
