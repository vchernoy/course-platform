import { parseSiteMount, type SiteMount } from "@/lib/site-mount";
import fs from "fs";
import { MESSENGER_ERROR, parseMessengerLink } from "@/lib/messenger";
import path from "path";
import yaml from "yaml";
import { listCollectionSlugs, readContentFile, siteDir } from "@/lib/content-roots";
import { assertSafeSlug, isSafeAssetSegment, isSafeSlug } from "@/lib/slug";
import { isIsoCalendarDate } from "@/lib/dates";
import { parseReleaseFields } from "@/lib/offering-release";
import { normalizeEmail } from "@/lib/students";

export type SiteVisibility = "private" | "public" | "unlisted";

export type SiteNavItem = {
  title: string;
  /** Logical page id: `index` maps to `pages/index.mdx`, otherwise `pages/<page>.mdx`. */
  page: string;
};

/**
 * Per-page settings under `pages:` in site.yaml (#73). A page can only narrow its site's visibility;
 * `draft` / `opensAt` hold it back for everyone but the site's team.
 */
export type SitePageSettings = {
  visibility?: SiteVisibility;
  draft?: boolean;
  opensAt?: string;
  /** Emails (normalized) who may open this page when it is private, besides the site's team. */
  sharedWith?: string[];
  /** Who may read it (#47): see {@link SiteAccess}. Overrides the site's `access`. */
  access?: SiteAccess;
  /** This page's language, when it differs from the site's (`language`). */
  language?: "en" | "ru";
  /**
   * The picture on this page's link preview card (Facebook, Telegram, …): a .png or .jpg path under
   * the site's `assets/` folder, such as `previews/compound-interest.png`. A custom card is
   * published only for pages that are already open and readable by everyone.
   */
  image?: string;
  /** When the article was published, YYYY-MM-DD (#47). A calendar date, not a moment: no time zone. */
  date?: string;
  /** When its text last changed, YYYY-MM-DD; never before `date`. */
  updated?: string;
  /** The https address of the copy search engines should prefer (lib/site-canonical.ts). */
  canonical?: string;
  /** The https addresses the article was published at before (Medium, Teletype, …). */
  originals?: string[];
};

/** Every setting a page may have under `pages.<slug>`. */
const PAGE_SETTINGS = ["visibility", "draft", "opensAt", "sharedWith", "access", "language", "image", "date", "updated", "canonical", "originals", "topics"];

/**
 * Who may read a page once it is open and visible (#47), on top of `visibility` (which only decides
 * listing and indexing): `public` (default), `members` (anyone signed in), or user groups of the
 * customer (`group:<id>`, config/groups.yaml in the private users source; any of several).
 * Everyone else sees the title, the first paragraph and how to get in; the page is not indexed.
 */
export type SiteAccess = { kind: "public" } | { kind: "members" } | { kind: "groups"; groups: string[] };

/** Parsed `site.yaml` (filesystem checks happen in {@link loadSite}). */
export type SiteMeta = SiteMount & {
  title: string;
  visibility?: SiteVisibility;
  navigation: SiteNavItem[];
  redirects?: Record<string, string>;
  articleNavigation?: { index: string; pages: string[]; shareInputs?: string[]; taxonomy?: true };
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


function prefix(msg: string) {
  return `site.yaml: ${msg}`;
}

const VISIBILITIES = new Set<SiteVisibility>(["private", "public", "unlisted"]);

/** How open a visibility is: a page may not be more open than its site. */
export const VISIBILITY_RANK: Record<SiteVisibility, number> = { private: 0, unlisted: 1, public: 2 };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseVisibility(raw: unknown, where: string): SiteVisibility | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !VISIBILITIES.has(raw.trim() as SiteVisibility)) {
    throw new Error(prefix(`${where} must be one of: private | public | unlisted`));
  }
  return raw.trim() as SiteVisibility;
}

function parseSharedWith(raw: unknown, where: string): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new Error(prefix(`${where} must be a list of email addresses`));
  const out: string[] = [];
  for (const [i, item] of raw.entries()) {
    // Never echo the value: it is an email address.
    if (typeof item !== "string" || !EMAIL.test(item.trim())) {
      throw new Error(prefix(`${where}[${i}] must be an email address`));
    }
    const email = normalizeEmail(item);
    if (!out.includes(email)) out.push(email);
  }
  return out;
}

/** `public` | `members` | `group:<id>` | a list of `group:<id>` (any of them). */
export function parseSiteAccess(raw: unknown, where: string): SiteAccess | undefined {
  if (raw === undefined) return undefined;
  const items = Array.isArray(raw) ? raw : [raw];
  const err = () => new Error(prefix(`${where} must be public, members, group:<id>, or a list of group:<id>`));
  if (!items.length || !items.every((x) => typeof x === "string")) throw err();
  const vals = (items as string[]).map((x) => x.trim());
  if (vals.length === 1 && vals[0] === "public") return { kind: "public" };
  if (vals.length === 1 && vals[0] === "members") return { kind: "members" };
  const groups: string[] = [];
  for (const v of vals) {
    const m = /^group:(.+)$/.exec(v);
    if (!m || !isSafeSlug(m[1]!)) throw err();
    if (!groups.includes(m[1]!)) groups.push(m[1]!);
  }
  return { kind: "groups", groups };
}

/** Validates parsed YAML from `site.yaml` (shape only; disk checks in {@link loadSite}). */
export function validateSiteContent(raw: unknown): SiteMeta {
  if (raw === null || typeof raw !== "object") {
    throw new Error(prefix(`root must be a mapping (object). Got: ${String(raw)}`));
  }

  const o = raw as Record<string, unknown>;

  if (typeof o.title !== "string" || !o.title.trim()) {
    throw new Error(prefix('"title" is required and must be a non-empty string'));
  }

  const siteVisibility = parseVisibility(o.visibility, '"visibility"');

  if (!("navigation" in o)) {
    throw new Error(prefix('"navigation" is required'));
  }
  if (!Array.isArray(o.navigation)) {
    throw new Error(prefix('"navigation" must be an array'));
  }

  const navigation: SiteNavItem[] = [];

  for (let i = 0; i < o.navigation.length; i++) {
    const item = o.navigation[i];
    const idx = `navigation[${i}]`;
    if (item === null || typeof item !== "object") {
      throw new Error(prefix(`${idx} must be an object`));
    }
    const row = item as Record<string, unknown>;
    if (typeof row.title !== "string" || !row.title.trim()) {
      throw new Error(prefix(`${idx}.title must be a non-empty string`));
    }
    if (typeof row.page !== "string" || !row.page.trim()) {
      throw new Error(prefix(`${idx}.page must be a non-empty string`));
    }
    const page = row.page.trim();
    if (page !== "index" && !isSafeSlug(page)) {
      throw new Error(prefix(`${idx}.page must be "index" or a safe slug, got ${JSON.stringify(page)}`));
    }
    navigation.push({ title: row.title.trim(), page });
  }

  const out: SiteMeta = {
    ...parseSiteMount(o),
    title: o.title.trim(),
    navigation,
  };
  if (siteVisibility) out.visibility = siteVisibility;
  const effective = siteVisibility ?? "private";
  if (o.language !== undefined) {
    if (o.language !== "en" && o.language !== "ru") throw new Error(prefix('"language" must be "en" or "ru"'));
    out.language = o.language;
  }
  if (o.messenger !== undefined) {
    const link = parseMessengerLink(o.messenger);
    if (!link) throw new Error(prefix(MESSENGER_ERROR));
    out.messenger = link;
  }

  Object.assign(out, parseReleaseFields(o, "", "site.yaml"));
  const siteAccess = parseSiteAccess(o.access, '"access"');
  if (siteAccess) out.access = siteAccess;
  const sharedWith = parseSharedWith(o.sharedWith, '"sharedWith"');
  if (sharedWith) {
    if (effective !== "private") throw new Error(prefix('"sharedWith" only applies to a private site (visibility: private)'));
    out.sharedWith = sharedWith;
  }

  if (o.articleNavigation !== undefined) {
    const group = o.articleNavigation as Record<string, unknown> | null;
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
    out.articleNavigation = { index: group.index, pages, ...(share ? { shareInputs: share } : {}),
      ...(group.taxonomy === true ? { taxonomy: true } : {}) };
  }

  if (o.redirects !== undefined) {
    if (!o.redirects || typeof o.redirects !== "object" || Array.isArray(o.redirects)) {
      throw new Error(prefix("redirects must map page slugs to site/page"));
    }
    const valid = (s: string) => isSafeSlug(s) && s !== "index" && s !== "opengraph-image";
    out.redirects = {};
    for (const [page, target] of Object.entries(o.redirects)) {
      const parts = typeof target === "string" ? target.split("/") : [];
      if (!valid(page) || parts.length !== 2 || !parts.every(valid)) {
        throw new Error(prefix("redirects must map safe page slugs to site/page"));
      }
      out.redirects[page] = target;
    }
  }

  if (o.pages !== undefined) {
    if (o.pages === null || typeof o.pages !== "object" || Array.isArray(o.pages)) {
      throw new Error(prefix('"pages" must be a mapping of page slug to settings'));
    }
    const pages: Record<string, SitePageSettings> = {};
    for (const [slug, value] of Object.entries(o.pages as Record<string, unknown>)) {
      const where = `pages.${slug}`;
      // Topic-only rows are not normal page metadata, even if the assignment slug is invalid.
      const topicOnly = value !== null && typeof value === "object" && !Array.isArray(value)
        && Object.hasOwn(value, "topics") && Object.keys(value).length === 1;
      if (topicOnly) continue;
      if (slug !== "index" && !isSafeSlug(slug)) throw new Error(prefix(`"pages" has an invalid page slug ${JSON.stringify(slug)}`));
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new Error(prefix(`${where} must be a mapping (${PAGE_SETTINGS.join(", ")})`));
      }
      const row = value as Record<string, unknown>;
      for (const key of Object.keys(row)) {
        if (!PAGE_SETTINGS.includes(key)) {
          throw new Error(prefix(`${where}.${key} is not a page setting (use ${PAGE_SETTINGS.join(", ")})`));
        }
      }
      // Taxonomy metadata is deliberately not part of SiteMeta (which can be serialized).
      // Validate it separately, so an invalid or orphaned topic-only setting cannot break pages,
      // sales or enrollment for this site. Existing non-topic settings still undergo strict checks.
      const settings: SitePageSettings = parseReleaseFields(row, where, "site.yaml");
      const visibility = parseVisibility(row.visibility, `${where}.visibility`);
      if (visibility) {
        if (VISIBILITY_RANK[visibility] > VISIBILITY_RANK[effective]) {
          throw new Error(prefix(`${where}.visibility "${visibility}" is more open than the site's "${effective}"; a page can only narrow it`));
        }
        settings.visibility = visibility;
      }
      const pageShared = parseSharedWith(row.sharedWith, `${where}.sharedWith`);
      if (pageShared) {
        if ((visibility ?? effective) !== "private") throw new Error(prefix(`${where}.sharedWith only applies to a private page (visibility: private)`));
        settings.sharedWith = pageShared;
      }
      const pageAccess = parseSiteAccess(row.access, `${where}.access`);
      if (pageAccess) settings.access = pageAccess;
      if (row.language !== undefined) {
        if (row.language !== "en" && row.language !== "ru") throw new Error(prefix(`${where}.language must be "en" or "ru"`));
        settings.language = row.language;
      }
      if (row.image !== undefined) settings.image = parsePageImage(row.image, `${where}.image`);
      Object.assign(settings, parseArticleFields(row, where));
      pages[slug] = settings;
    }
    out.pages = pages;
  }
  return out;
}

/** `date`, `updated`, `canonical` and `originals` of `pages.<slug>` (#47); all optional. */
function parseArticleFields(row: Record<string, unknown>, where: string): Pick<SitePageSettings, "date" | "updated" | "canonical" | "originals"> {
  const out: Pick<SitePageSettings, "date" | "updated" | "canonical" | "originals"> = {};
  if (row.date !== undefined) out.date = parsePageDate(row.date, `${where}.date`);
  if (row.updated !== undefined) out.updated = parsePageDate(row.updated, `${where}.updated`);
  if (out.date && out.updated && out.updated < out.date) {
    throw new Error(prefix(`${where}.updated (${out.updated}) is before ${where}.date (${out.date})`));
  }
  if (row.canonical !== undefined) out.canonical = parseHttpsUrl(row.canonical, `${where}.canonical`);
  if (row.originals !== undefined) {
    if (!Array.isArray(row.originals)) throw new Error(prefix(`${where}.originals must be a list of https:// addresses`));
    const urls = row.originals.map((url, i) => parseHttpsUrl(url, `${where}.originals[${i}]`));
    const twice = urls.find((url, i) => urls.indexOf(url) !== i);
    if (twice) throw new Error(prefix(`${where}.originals lists ${twice} twice`));
    out.originals = urls;
  }
  return out;
}

function parsePageDate(value: unknown, where: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!isIsoCalendarDate(text)) throw new Error(prefix(`${where} must be a real date written as YYYY-MM-DD, such as 2026-05-01 (got ${JSON.stringify(value)})`));
  return text;
}

function parseHttpsUrl(value: unknown, where: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  const url = /^https:\/\/[^\s\\]+$/i.test(text) && URL.canParse(text) ? new URL(text) : null;
  if (!url || url.username || url.password) {
    throw new Error(prefix(`${where} must be a full https:// address, such as https://example.com/article`));
  }
  return text;
}

/** Picture types the link preview card can draw. */
export const PAGE_IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg"] as const;

/** `pages.<slug>.image`: a relative .png/.jpg path under `assets/`, no `..` or absolute paths. */
function parsePageImage(value: unknown, where: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(prefix(`${where} must be a file path under assets/, such as previews/page.png`));
  const rel = value.trim().replace(/^(\.\.\/)?assets\//, "");
  const segments = rel.split("/");
  if (rel.startsWith("/") || segments.some((s) => !isSafeAssetSegment(s))) {
    throw new Error(prefix(`${where} must be a file path under assets/, such as previews/page.png (got ${JSON.stringify(value)})`));
  }
  if (!PAGE_IMAGE_EXTENSIONS.some((ext) => rel.toLowerCase().endsWith(ext))) {
    throw new Error(prefix(`${where} must be a .png or .jpg file (got ${JSON.stringify(value)})`));
  }
  return rel;
}

/** Folder of a configured site; throws "Site not found" when no source has it. */
function requireSiteDir(siteSlug: string): string {
  const dir = siteDir(siteSlug);
  if (!dir) throw new Error(`Site not found: ${siteSlug} (no configured source has it)`);
  return dir;
}

export function siteYamlPath(siteSlug: string): string {
  return path.join(/*turbopackIgnore: true*/ requireSiteDir(siteSlug), "site.yaml");
}

export function sitePagesDir(siteSlug: string): string {
  return path.join(/*turbopackIgnore: true*/ requireSiteDir(siteSlug), "pages");
}

/** Path to the MDX file for a logical page slug (`index` → `index.mdx`). */
export function sitePageFilePath(siteSlug: string, pageSlug: string): string {
  assertSafeSlug("siteSlug", siteSlug);
  if (pageSlug === "index") {
    return path.join(/*turbopackIgnore: true*/ sitePagesDir(siteSlug), "index.mdx");
  }
  assertSafeSlug("pageSlug", pageSlug);
  return path.join(/*turbopackIgnore: true*/ sitePagesDir(siteSlug), `${pageSlug}.mdx`);
}

function verifySiteOnDisk(siteSlug: string, meta: SiteMeta): void {
  const indexPath = sitePageFilePath(siteSlug, "index");
  if (!fs.existsSync(indexPath)) {
    throw new Error(`Site "${siteSlug}" is missing required ${path.relative(process.cwd(), indexPath)}`);
  }

  for (const page of new Set([...Object.keys(meta.pages ?? {}), ...(meta.articleNavigation?.pages ?? [])])) {
    if (!fs.existsSync(sitePageFilePath(siteSlug, page))) {
      throw new Error(prefix(`pages.${page} has no page file (pages/${page}.mdx)`));
    }
    const image = meta.pages?.[page]?.image;
    if (image && !fs.existsSync(path.join(/*turbopackIgnore: true*/ requireSiteDir(siteSlug), "assets", image))) {
      throw new Error(prefix(`pages.${page}.image: assets/${image} does not exist`));
    }
  }

  for (let i = 0; i < meta.navigation.length; i++) {
    const { page } = meta.navigation[i]!;
    const p = sitePageFilePath(siteSlug, page);
    if (!fs.existsSync(p)) {
      throw new Error(
        prefix(
          `navigation[${i}] points to missing page file for "${page}" (${path.relative(process.cwd(), p)})`
        )
      );
    }
  }
}

export function loadSite(siteSlug: string): SiteMeta {
  assertSafeSlug("siteSlug", siteSlug);
  const yamlPath = siteYamlPath(siteSlug);
  if (!fs.existsSync(yamlPath)) {
    throw new Error(`Site not found: ${siteSlug} (missing ${yamlPath})`);
  }
  const raw = yaml.parse(readContentFile(yamlPath));
  const meta = validateSiteContent(raw);
  verifySiteOnDisk(siteSlug, meta);
  return meta;
}

/**
 * Site folders (public and private content roots) that have `site.yaml` and `pages/index.mdx`.
 * Invalid YAML is skipped (same spirit as listing offerings with broken yaml still appearing — callers use {@link loadSite} which throws).
 */
export function listSiteSlugs(): string[] {
  const slugs: string[] = [];
  for (const slug of listCollectionSlugs("sites")) {
    if (!fs.existsSync(siteYamlPath(slug))) continue;
    if (!fs.existsSync(sitePageFilePath(slug, "index"))) continue;
    try {
      const raw = yaml.parse(readContentFile(siteYamlPath(slug)));
      const meta = validateSiteContent(raw);
      verifySiteOnDisk(slug, meta);
      slugs.push(slug);
    } catch {
      /* skip invalid sites */
    }
  }
  slugs.sort();
  return slugs;
}

/** Basenames under `pages/` as logical slugs (`index.mdx` → `index`). */
export function listSitePageSlugs(siteSlug: string): string[] {
  assertSafeSlug("siteSlug", siteSlug);
  const dir = sitePagesDir(siteSlug);
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!name.isFile() || !name.name.endsWith(".mdx")) continue;
    const base = name.name.slice(0, -".mdx".length);
    if (base === "index") {
      out.push("index");
      continue;
    }
    if (isSafeSlug(base)) out.push(base);
  }
  out.sort((a, b) => {
    if (a === "index") return -1;
    if (b === "index") return 1;
    return a.localeCompare(b);
  });
  return out;
}

/**
 * Every page slug the site routes can render: each `pages/<slug>.mdx` entry whatever its type
 * (a symlink too, as loadSitePageSource follows it), with `index` or a safe slug. The asset index
 * (lib/asset-index.ts) uses it so it covers exactly the pages people can open.
 */
export function sitePageSlugsOnDisk(siteSlug: string): string[] {
  assertSafeSlug("siteSlug", siteSlug);
  const dir = sitePagesDir(siteSlug);
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".mdx")) continue;
    const base = name.slice(0, -".mdx".length);
    if (base === "index" || isSafeSlug(base)) out.push(base);
  }
  return out.sort();
}

export function loadSitePageSource(siteSlug: string, pageSlug: string): string {
  assertSafeSlug("siteSlug", siteSlug);
  if (pageSlug !== "index") {
    assertSafeSlug("pageSlug", pageSlug);
  }
  const filePath = sitePageFilePath(siteSlug, pageSlug);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Site page missing: ${filePath}`);
  }
  return readContentFile(filePath);
}

/** Treat missing visibility as private (safest default). */
export function effectiveSiteVisibility(meta: SiteMeta): SiteVisibility {
  return meta.visibility ?? "private";
}

/** Whether the site's visibility lets visitors in (public or unlisted). Drafts and per-page settings: lib/site-access.ts. */
export function isPublicSite(meta: SiteMeta): boolean {
  const v = effectiveSiteVisibility(meta);
  return v === "public" || v === "unlisted";
}

/** The language of a site page's text: the page's own setting, else the site's, else English. */
export function sitePageLanguage(meta: SiteMeta, pageSlug: string): "en" | "ru" {
  return meta.pages?.[pageSlug]?.language ?? meta.language ?? "en";
}
