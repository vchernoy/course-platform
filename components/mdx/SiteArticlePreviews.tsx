import { siteAlternates } from "@/lib/site-mount";
import Link from "next/link";
import { buildSiteAssetHref, safeSiteAssetFilePath, siteCoverThumbnailPath } from "@/lib/site-assets";
import { sitePageView } from "@/lib/site-access";
import { sitePageDescription, sitePageTitle } from "@/lib/site-page-meta";
import { resolveSiteRedirect } from "@/lib/site-redirects";
import { isSafeSlug } from "@/lib/slug";
import { loadSite, loadSitePageSource, type SiteMeta } from "@/lib/sites";

type ArticleCoverProps = { alt?: string };
type ArticleRowProps = { page: string; title?: string; summary?: string; note?: string; steps?: string; keywords?: string };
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

    ArticleRow({ page, title, summary, note, steps, keywords }: ArticleRowProps) {
      if (typeof page !== "string" || !isSafeSlug(page)) return null;
      const origin = getSite();
      if (!origin) return null;
      let target;
      let source: string;
      try {
        target = resolveSiteRedirect(siteSlug, origin, page) ?? { siteSlug, site: origin, page };
        // Check the destination even when the old index is public.
        if (!sitePageView(target.site, target.page, { isTeam: false }, Date.now())?.indexable) return null;
        source = loadSitePageSource(target.siteSlug, target.page);
      } catch {
        return null;
      }
      const label = copy(title) || sitePageTitle(target.site, target.page, source);
      const description = copy(summary) || sitePageDescription(source);
      const context = copy(note);
      const image = target.site.pages?.[target.page]?.image;
      const smaller = image && siteCoverThumbnailPath(image);
      const thumb = smaller && safeSiteAssetFilePath(target.siteSlug, smaller.split("/")) ? smaller : image;
      const { canonical: href, languages } = siteAlternates(target.siteSlug, target.page);
      return (
        <Link
          href={href}
          prefetch={false}
          data-site-article-row=""
          data-keywords={copy(keywords) || undefined}
          data-steps={copy(steps) || undefined}
          data-progress-id={copy(steps) ? languages?.en ?? href : undefined}
          aria-label={label}
          className={`my-2.5 grid items-start gap-x-3 gap-y-1 rounded-lg border border-zinc-200 bg-white p-3 text-zinc-800 no-underline hover:border-zinc-300 hover:bg-zinc-50 sm:gap-x-4 ${thumb ? "grid-cols-[6rem_minmax(0,1fr)] sm:grid-cols-[9rem_minmax(0,1fr)]" : "grid-cols-1"}`}
        >
          {thumb ? (
            // eslint-disable-next-line @next/next/no-img-element -- public site assets; optional local thumbnail
            <img
              src={buildSiteAssetHref(target.siteSlug, thumb)}
              alt=""
              width={144}
              height={76}
              loading="lazy"
              decoding="async"
              className={`aspect-[1200/630] h-auto w-full rounded object-cover ${description ? "sm:row-span-2" : ""}`}
            />
          ) : null}
          <span className="min-w-0 wrap-break-word">
            <span className="block font-semibold leading-snug text-blue-700">{label}</span>
            {context ? <span className="mt-0.5 block text-xs text-zinc-500">{context}</span> : null}
          </span>
          {description ? (
            <span className={`min-w-0 wrap-break-word text-sm leading-snug text-zinc-700 ${thumb ? "col-span-2 sm:col-span-1 sm:col-start-2" : ""}`}>
              {description}
            </span>
          ) : null}
        </Link>
      );
    },
  };
}
