import { isSafeSlug } from "@/lib/slug";

export type SiteMount = {
  /** Public parent site and one section, e.g. "investing/ru". */
  mount?: string;
  /** Logical page to public basename. "index" denotes the section root. */
  mountPages?: Record<string, string>;
  /** Explicitly paired with the parent's article of the same public basename. */
  mountTranslations?: string[];
};

function pageSegment(value: unknown): value is string {
  return typeof value === "string" && isSafeSlug(value) && value !== "opengraph-image";
}

export function parseSiteMount(raw: Record<string, unknown>): SiteMount {
  if (raw.mount === undefined && raw.mountPages === undefined && raw.mountTranslations === undefined) return {};
  const parts = typeof raw.mount === "string" ? raw.mount.split("/") : [];
  if (parts.length !== 2 || !parts.every(pageSegment) || parts[1] === "index") {
    throw new Error("site.yaml: mount must be site/section");
  }
  const mount = parts.join("/");
  const translations = raw.mountTranslations ?? [];
  if (!Array.isArray(translations) || !translations.every(pageSegment) || new Set(translations).size !== translations.length) {
    throw new Error("site.yaml: mountTranslations must be a list of unique page ids");
  }
  const paired = translations.length ? { mountTranslations: translations } : {};
  if (raw.mountPages === undefined) return { mount, ...paired };
  if (!raw.mountPages || typeof raw.mountPages !== "object" || Array.isArray(raw.mountPages)) {
    throw new Error("site.yaml: mountPages must be a mapping");
  }
  const mountPages: Record<string, string> = {};
  for (const [id, slug] of Object.entries(raw.mountPages)) {
    if (!pageSegment(id) || !pageSegment(slug)) throw new Error("site.yaml: invalid mountPages page id or slug");
    mountPages[id] = slug;
  }
  return { mount, mountPages, ...paired };
}

export function logicalSitePath(site: string, page = "index"): string {
  return page === "index" ? `/s/${site}` : `/s/${site}/${page}`;
}

export function mountedPageSlug(page: string, meta: SiteMount): string {
  return meta.mountPages && Object.hasOwn(meta.mountPages, page) ? meta.mountPages[page]! : page;
}

/** Only prevalidated public paths are injected into the proxy and server bundles by next.config. */
const published = new Map<string, string>(Object.entries(JSON.parse(process.env.CP_SITE_MOUNTS ?? "{}")));
const incoming = new Map([...published].map(([from, to]) => [to, from]));

export function publicSitePath(site: string, page = "index"): string {
  const path = logicalSitePath(site, page);
  return published.get(path) ?? path;
}

/** The RSS feed's file name, next to the site's pages (app/s/[siteSlug]/feed.xml). A page slug has no dots. */
const FEED = "feed.xml";

/** The public path of a site's feed: beside its home page, so inside the section of a mounted site. */
export function publicFeedPath(site: string, meta: SiteMount): string {
  return `${published.get(logicalSitePath(site, siteHomePage(meta))) ?? logicalSitePath(site)}/${FEED}`;
}

/** Resolve before cache and referral decisions. All authorization still uses the original site and page. */
export function logicalRequestPath(pathname: string): string {
  // A mounted section's feed: /s/<site>/<section>/feed.xml. The section root is the mounted home page.
  const section = /^(\/s\/[^/]+\/[^/]+)\/feed\.xml$/.exec(pathname)?.[1];
  const home = section && incoming.get(section);
  if (home) return `${logicalSitePath(home.split("/")[2]!)}/${FEED}`;
  return incoming.get(pathname) ?? pathname;
}

export type SiteLanguages = Record<string, Record<string, string>>;
const languages: SiteLanguages = JSON.parse(process.env.CP_SITE_TRANSLATIONS ?? "{}");

export function siteAlternates(site: string, page: string) {
  const canonical = publicSitePath(site, page);
  return { canonical, languages: languages[canonical] };
}

/**
 * The site's mount when this build published it, else none: a mount in site.yaml has no effect while
 * something is wrong with it, such as a parent site that is a draft (lib/build-site-mounts.ts), and
 * the pages are at the site's own address.
 */
export function publishedMount(site: string, meta: SiteMount): SiteMount {
  return meta.mount && published.has(logicalSitePath(site, siteHomePage(meta))) ? meta : {};
}

export function siteHomePage(site: SiteMount): string {
  return Object.entries(site.mountPages ?? {}).find(([, name]) => name === "index")?.[0] ?? "index";
}
