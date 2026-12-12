import Link from "next/link";
import { buildSiteAssetHref, safeSiteAssetFilePath, siteCoverThumbnailPath } from "@/lib/site-assets";
import { sitePageView } from "@/lib/site-access";
import { sitePageDescription, sitePageTitle } from "@/lib/site-page-meta";
import { isSafeSlug } from "@/lib/slug";
import { loadSite, loadSitePageSource, type SiteMeta } from "@/lib/sites";

type ArticleCoverProps = { alt?: string };
type ArticleRowProps = { page: string; title?: string; summary?: string; note?: string };
const copy = (value: unknown) => typeof value === "string" ? value.trim() : "";

/** Opt-in site MDX components. All three kinds of preview use the page's configured image. */
export function createSiteArticlePreviews(siteSlug: string, pageSlug?: string) {
  // Share one on-disk site lookup across all cards in the same MDX document.
  let site: SiteMeta | null | undefined;
  function getSite() {
    if (site === undefined) {
      try {
        site = loadSite(siteSlug);
      } catch {
        site = null;
      }
    }
    return site;
  }

  return {
    ArticleCover({ alt }: ArticleCoverProps) {
      if (!pageSlug || !isSafeSlug(pageSlug)) return null;
      const image = getSite()?.pages?.[pageSlug]?.image;
      if (!image) return null;
      return (
        // eslint-disable-next-line @next/next/no-img-element -- site assets use the site's asset route
        <img
          data-site-article-cover=""
          src={buildSiteAssetHref(siteSlug, image)}
          alt={copy(alt)}
          width={1200}
          height={630}
          decoding="async"
          className="my-5 aspect-[1200/630] w-full max-w-xl rounded-lg object-cover"
        />
      );
    },

    ArticleRow({ page, title, summary, note }: ArticleRowProps) {
      if (typeof page !== "string" || !isSafeSlug(page)) return null;
      const site = getSite();
      // This is a public discovery row, not a way to read an unlisted or restricted page.
      if (!site || !sitePageView(site, page, { isTeam: false }, Date.now())?.indexable) return null;
      let source: string;
      try {
        source = loadSitePageSource(siteSlug, page);
      } catch {
        return null;
      }
      const label = copy(title) || sitePageTitle(site, page, source);
      const description = copy(summary) || sitePageDescription(source);
      const context = copy(note);
      const image = site.pages?.[page]?.image;
      const smaller = image && siteCoverThumbnailPath(image);
      const thumb = smaller && safeSiteAssetFilePath(siteSlug, smaller.split("/")) ? smaller : image;
      const href = page === "index" ? `/s/${siteSlug}` : `/s/${siteSlug}/${page}`;
      return (
        <Link
          href={href}
          prefetch={false}
          data-site-article-row=""
          aria-label={label}
          className="my-2.5 flex items-start gap-3 rounded-lg border border-zinc-200 bg-white p-3 text-zinc-800 no-underline hover:border-zinc-300 hover:bg-zinc-50 sm:gap-4"
        >
          {thumb ? (
            // eslint-disable-next-line @next/next/no-img-element -- public site assets; optional local thumbnail
            <img
              src={buildSiteAssetHref(siteSlug, thumb)}
              alt=""
              width={144}
              height={76}
              loading="lazy"
              decoding="async"
              className="aspect-[1200/630] h-auto w-24 shrink-0 rounded object-cover sm:w-36"
            />
          ) : null}
          <span className="min-w-0 flex-1 wrap-break-word">
            <span className="block font-semibold leading-snug text-blue-700">{label}</span>
            {context ? <span className="mt-0.5 block text-xs text-zinc-500">{context}</span> : null}
            {description ? <span className="mt-1 block text-sm leading-snug text-zinc-700">{description}</span> : null}
          </span>
        </Link>
      );
    },
  };
}
