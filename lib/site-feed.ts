import { platformOrigin } from "@/lib/brand";
import { SIGNED_OUT_SITE_VIEWER, siteEntryHref, siteListedPublicly, sitePageView } from "@/lib/site-access";
import { publicFeedPath, publicSitePath } from "@/lib/site-mount";
import { sitePageDescription, sitePageTitle } from "@/lib/site-page-meta";
import { loadSite, loadSitePageSource, type SiteMeta } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";

// A site's RSS 2.0 feed (#47): /s/<site>/feed.xml. One copy for everybody, so it is built for a
// signed-out reader and never reads the request.

/**
 * The articles in the feed, newest first (same day: in the order of `articleNavigation.pages`): those
 * with a `date` that anyone may find and read. Drafts, scheduled, private, unlisted, members-only and
 * group pages stay out, by the same rule as the sitemap and the pages' own robots tag. None at all
 * while the site isn't one anyone may find, since its feed then answers 404.
 */
export function siteFeedPages(site: SiteMeta, nowMs: number): { page: string; date: string }[] {
  if (!siteListedPublicly(site, nowMs)) return [];
  return (site.articleNavigation?.pages ?? [])
    .flatMap((page) => {
      const date = site.pages?.[page]?.date;
      return date && sitePageView(site, page, SIGNED_OUT_SITE_VIEWER, nowMs)?.indexable ? [{ page, date }] : [];
    })
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** Text for an XML element or attribute; characters XML 1.0 doesn't allow are dropped. */
export function xmlText(text: string): string {
  return text
    .replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * RSS wants a moment, and an article has only a calendar date: noon UTC falls on that date in
 * (nearly) every time zone, while midnight would show as the day before in America.
 */
function pubDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toUTCString();
}

/** The feed's XML, or null (answer 404) when the site is missing or not one anyone may find. */
export function siteFeedXml(siteSlug: string, nowMs: number): string | null {
  if (!isSafeSlug(siteSlug)) return null;
  let site: SiteMeta;
  try {
    site = loadSite(siteSlug);
  } catch {
    return null;
  }
  if (!siteListedPublicly(site, nowMs)) return null;
  const base = platformOrigin();
  const items = siteFeedPages(site, nowMs).map(({ page, date }) => {
    const source = loadSitePageSource(siteSlug, page);
    const url = xmlText(base + publicSitePath(siteSlug, page));
    const description = sitePageDescription(source);
    return [
      "    <item>",
      `      <title>${xmlText(sitePageTitle(site, page, source))}</title>`,
      `      <link>${url}</link>`,
      `      <guid isPermaLink="true">${url}</guid>`,
      `      <pubDate>${pubDate(date)}</pubDate>`,
      ...(description ? [`      <description>${xmlText(description)}</description>`] : []),
      "    </item>",
    ].join("\n");
  });
  const title = xmlText(site.title);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${title}</title>`,
    `    <link>${xmlText(base + siteEntryHref(siteSlug, site, nowMs))}</link>`,
    // RSS requires a channel description; a site has only its title.
    `    <description>${title}</description>`,
    `    <language>${site.language ?? "en"}</language>`,
    `    <atom:link href="${xmlText(base + publicFeedPath(siteSlug, site))}" rel="self" type="application/rss+xml"/>`,
    ...items,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}
