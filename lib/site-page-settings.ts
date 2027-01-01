/**
 * The settings of single pages, `pages:` in site.yaml: who may open a page, when, and what an article
 * says about itself (dates, addresses, picture).
 */
import { isIsoCalendarDate } from "@/lib/dates";
import { parseReleaseFields } from "@/lib/offering-release";
import { parseSharedWith, parseSiteAccess, VISIBILITY_RANK, type SiteAccess, type SiteVisibility } from "@/lib/site-audience";
import { isSafeAssetSegment, isSafeSlug } from "@/lib/slug";
import { definedFields, parseVisibility } from "@/lib/yaml-fields";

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

/** Every setting a page may have under `pages.<slug>`; the compiler compares them with the type. `topics`: see isTopicOnly. */
const PAGE_SETTINGS = Object.keys({
  visibility: true,
  draft: true,
  opensAt: true,
  sharedWith: true,
  access: true,
  language: true,
  image: true,
  date: true,
  updated: true,
  canonical: true,
  originals: true,
  topics: true,
} satisfies Record<keyof SitePageSettings | "topics", true>);

const FILE = "site.yaml";

function prefix(msg: string) {
  return `${FILE}: ${msg}`;
}

/** The whole `pages:` mapping, by page slug. A page can only narrow `siteVisibility`, the one in effect for the site. */
export function parsePages(raw: unknown, siteVisibility: SiteVisibility): Record<string, SitePageSettings> | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(prefix('"pages" must be a mapping of page slug to settings'));
  }
  const pages: Record<string, SitePageSettings> = {};
  for (const [slug, value] of Object.entries(raw)) {
    // Topic-only rows are not normal page metadata, even if the assignment slug is invalid.
    if (isTopicOnly(value)) continue;
    if (slug !== "index" && !isSafeSlug(slug)) throw new Error(prefix(`"pages" has an invalid page slug ${JSON.stringify(slug)}`));
    pages[slug] = parsePageSettings(value, `pages.${slug}`, siteVisibility);
  }
  return pages;
}

/**
 * Taxonomy metadata is deliberately not part of SiteMeta (which can be serialized). It is validated
 * separately (lib/site-taxonomy.ts), so an invalid or orphaned topic-only setting cannot break pages,
 * sales or enrollment for this site. Existing non-topic settings still undergo strict checks.
 */
function isTopicOnly(value: unknown): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.hasOwn(value, "topics") && Object.keys(value).length === 1;
}

function parsePageSettings(raw: unknown, where: string, siteVisibility: SiteVisibility): SitePageSettings {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(prefix(`${where} must be a mapping (${PAGE_SETTINGS.join(", ")})`));
  }
  const row = raw as Record<string, unknown>;
  for (const key of Object.keys(row)) {
    if (!PAGE_SETTINGS.includes(key)) {
      throw new Error(prefix(`${where}.${key} is not a page setting (use ${PAGE_SETTINGS.join(", ")})`));
    }
  }
  // The first problem is the one reported, so the settings are checked in this order.
  const release = parseReleaseFields(row, where, FILE);
  const visibility = parsePageVisibility(row.visibility, `${where}.visibility`, siteVisibility);
  return definedFields<SitePageSettings>({
    ...release,
    visibility,
    sharedWith: parseSharedWith(row.sharedWith, `${where}.sharedWith`, visibility ?? siteVisibility, "page"),
    access: parseSiteAccess(row.access, `${where}.access`),
    language: parseLanguage(row.language, `${where}.language`),
    image: parsePageImage(row.image, `${where}.image`),
    ...parseArticleFields(row, where),
  });
}

function parsePageVisibility(raw: unknown, where: string, siteVisibility: SiteVisibility): SiteVisibility | undefined {
  const visibility = parseVisibility(raw, where, FILE);
  if (visibility && VISIBILITY_RANK[visibility] > VISIBILITY_RANK[siteVisibility]) {
    throw new Error(prefix(`${where} "${visibility}" is more open than the site's "${siteVisibility}"; a page can only narrow it`));
  }
  return visibility;
}

/** A page's language; the site's own `language:` has the same rule. */
export function parseLanguage(raw: unknown, where: string): "en" | "ru" | undefined {
  if (raw !== undefined && raw !== "en" && raw !== "ru") throw new Error(prefix(`${where} must be "en" or "ru"`));
  return raw;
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
function parsePageImage(value: unknown, where: string): string | undefined {
  if (value === undefined) return undefined;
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
