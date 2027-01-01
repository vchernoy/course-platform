/**
 * site.yaml: what a site may say (SiteMeta), and the check of a parsed file. Pure: the file is read,
 * and compared with the site's folder, in lib/sites.ts. The larger parts have a module each:
 * lib/site-mount.ts, site-audience.ts, site-page-settings.ts and offering-release.ts.
 */
import { parseReleaseFields } from "@/lib/offering-release";
import { parseSharedWith, parseSiteAccess, type SiteAccess, type SiteVisibility } from "@/lib/site-audience";
import { parseSiteMount, type SiteMount } from "@/lib/site-mount";
import { parseLanguage, parsePages, type SitePageSettings } from "@/lib/site-page-settings";
import { isSafeSlug } from "@/lib/slug";
import { definedFields, parseMessenger, parseVisibility, requireObject, requireRoot, requireText, requireTitle } from "@/lib/yaml-fields";
import { refuseUnknownKeys, type KnownKeys } from "@/lib/yaml-keys";

export type SiteNavItem = {
  title: string;
  /** Logical page id: `index` maps to `pages/index.mdx`, otherwise `pages/<page>.mdx`. */
  page: string;
};

export type SiteArticleNavigation = { index: string; pages: string[]; shareInputs?: string[]; taxonomy?: true };

/** Parsed `site.yaml` (filesystem checks happen in loadSite, lib/sites.ts). */
export type SiteMeta = SiteMount & {
  title: string;
  visibility?: SiteVisibility;
  navigation: SiteNavItem[];
  redirects?: Record<string, string>;
  articleNavigation?: SiteArticleNavigation;
  draft?: boolean;
  opensAt?: string;
  /** Emails (normalized) who may open the private site, besides its team. */
  sharedWith?: string[];
  /** Settings of single pages, keyed by page slug (`index` for the home page). */
  pages?: Record<string, SitePageSettings>;
  /** Who may read its pages (#47); a page's own `access` overrides it. */
  access?: SiteAccess;
  /** The pages' language (`lang` of the page text); default English. Optional notes are in the other one. */
  language?: "en" | "ru";
  /** A Messenger link (https://m.me/…) shown under the site's contact forms (lib/messenger.ts). */
  messenger?: string;
};

const NAVIGATION_KEYS: KnownKeys<keyof SiteNavItem> = { name: "a navigation", keys: { title: true, page: true } };
const ARTICLE_NAVIGATION_KEYS: KnownKeys<keyof SiteArticleNavigation> = {
  name: "an articleNavigation",
  keys: { index: true, pages: true, shareInputs: true, taxonomy: true },
};
/** `pages` refuses unknown settings itself (lib/site-page-settings.ts); `redirects` and `mountPages` have page names as keys. */
const SITE_KEYS: KnownKeys<keyof SiteMeta> = {
  name: "a site",
  keys: {
    title: true,
    visibility: true,
    navigation: NAVIGATION_KEYS,
    draft: true,
    opensAt: true,
    access: true,
    sharedWith: true,
    pages: true,
    articleNavigation: ARTICLE_NAVIGATION_KEYS,
    language: true,
    messenger: true,
    redirects: true,
    mount: true,
    mountPages: true,
    mountTranslations: true,
  },
};

const FILE = "site.yaml";

function prefix(msg: string) {
  return `${FILE}: ${msg}`;
}

/** Validates parsed YAML from `site.yaml` (shape only; disk checks in loadSite, lib/sites.ts). */
export function validateSiteContent(raw: unknown): SiteMeta {
  const o = requireRoot(raw, FILE);
  // The first problem is the one reported, so the fields are checked in this order.
  const title = requireTitle(o.title, FILE);
  const visibility = parseVisibility(o.visibility, '"visibility"', FILE);
  const navigation = parseNavigation(o);
  // Missing visibility is private, the safest default.
  const effective = visibility ?? "private";
  const site = definedFields<SiteMeta>({
    ...parseSiteMount(o),
    title,
    navigation,
    visibility,
    language: parseLanguage(o.language, '"language"'),
    messenger: parseMessenger(o.messenger, FILE),
    ...parseReleaseFields(o, "", FILE),
    access: parseSiteAccess(o.access, '"access"'),
    sharedWith: parseSharedWith(o.sharedWith, '"sharedWith"', effective, "site"),
    articleNavigation: parseArticleNavigation(o.articleNavigation, navigation),
    redirects: parseRedirects(o.redirects),
    pages: parsePages(o.pages, effective),
  });
  // Last, so that a file with a mistake above is refused with the same message as ever (#485).
  refuseUnknownKeys(o, SITE_KEYS, FILE);
  return site;
}

function parseNavigation(o: Record<string, unknown>): SiteNavItem[] {
  if (!("navigation" in o)) throw new Error(prefix('"navigation" is required'));
  if (!Array.isArray(o.navigation)) throw new Error(prefix('"navigation" must be an array'));
  // Array.from: map would skip a hole in the array, and the result would have it too.
  return Array.from(o.navigation, (item: unknown, i) => {
    const where = `navigation[${i}]`;
    const row = requireObject(item, where, FILE);
    const title = requireText(row.title, `${where}.title`, FILE);
    const page = requireText(row.page, `${where}.page`, FILE);
    if (page !== "index" && !isSafeSlug(page)) {
      throw new Error(prefix(`${where}.page must be "index" or a safe slug, got ${JSON.stringify(page)}`));
    }
    return { title, page };
  });
}

/** The list of articles on the `index` page, which must be one of the pages in `navigation`. */
function parseArticleNavigation(raw: unknown, navigation: readonly SiteNavItem[]): SiteArticleNavigation | undefined {
  if (raw === undefined) return undefined;
  const group = raw as Record<string, unknown> | null;
  if (!group || typeof group.index !== "string" || !navigation.some(item => item.page === group.index)
    || !Array.isArray(group.pages) || group.pages.some(p => typeof p !== "string" || !isSafeSlug(p) || p === group.index)
    || new Set(group.pages).size !== group.pages.length) {
    throw new Error(prefix("articleNavigation requires a navigation index and unique article page slugs"));
  }
  const pages: string[] = group.pages;
  const share = group.shareInputs;
  if (share !== undefined && (!Array.isArray(share) || share.some(p => !pages.includes(p))
    || new Set(share).size !== share.length)) {
    throw new Error(prefix("articleNavigation.shareInputs must list unique article slugs from pages"));
  }
  // Optional discovery is deliberately fail-closed, never a reason to reject ordinary pages.
  return { index: group.index, pages, ...(share ? { shareInputs: share } : {}),
    ...(group.taxonomy === true ? { taxonomy: true } : {}) };
}

/** Old page slugs and the site/page that each one moved to (lib/site-redirects.ts). */
function parseRedirects(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(prefix("redirects must map page slugs to site/page"));
  }
  const valid = (s: string) => isSafeSlug(s) && s !== "index" && s !== "opengraph-image";
  const redirects: Record<string, string> = {};
  for (const [page, target] of Object.entries(raw)) {
    const parts = typeof target === "string" ? target.split("/") : [];
    if (!valid(page) || parts.length !== 2 || !parts.every(valid)) {
      throw new Error(prefix("redirects must map safe page slugs to site/page"));
    }
    redirects[page] = target;
  }
  return redirects;
}
