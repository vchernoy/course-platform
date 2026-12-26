import { loadArticleIndexTaxonomy } from "@/lib/site-article-taxonomy";
import { approvedPythonSite } from "@/lib/site-python-trust";
import { createHash } from "node:crypto";
import { ArticleNavigation } from "@/components/site/ArticleNavigation";
import { logicalSitePath, mountedPageSlug, publicFeedPath, publicSitePath, publishedMount, siteHomePage } from "@/lib/site-mount";
import { LegacyInputsProvider } from "@/components/mdx/LegacyInputsProvider";
import { legacyInputPath } from "@/lib/site-redirect-manifest";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Suspense } from "react";
import { SiteAccountLink } from "@/components/site/SiteAccountLink";
import { SitePageStateNote } from "@/components/site/SitePageStateNote";
import { LockedSitePage } from "@/components/site/LockedSitePage";
import { EnNotesToggle } from "@/components/theme/EnNotesToggle";
import { RuNotesToggle } from "@/components/theme/RuNotesToggle";
import { PLATFORM_NAME } from "@/lib/brand";
import { compileSitePageMdx } from "@/lib/mdx-site-compile";
import { trackSalesPageReferralVisit } from "@/lib/referral-visit";
import { hasEnNotes, hasRuNotes } from "@/lib/ru-notes";
import { canEnterSite, SIGNED_OUT_SITE_VIEWER, siteNowMs, sitePageOwnLabel, sitePageView, type SiteViewer } from "@/lib/site-access";
import { DEFAULT_SITE_OG_IMAGE, siteOgImage } from "@/lib/site-og-images";
import { loadSitePageForViewer, sitePageSourceOrNull } from "@/lib/site-page-load";
import { siteFeedPages } from "@/lib/site-feed";
import { siteSearchLinks } from "@/lib/site-canonical";
import { currentSiteViewer } from "@/lib/site-viewer";
import { sitePageDescription, sitePageTitle } from "@/lib/site-page-meta";
import { loadSite, sitePageLanguage } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";

// What /s/<site>[/<page>] renders, for one viewer. Two sets of routes use it (#257):
// - app/s: per request, for whoever is signed in (and for referral links, which are counted);
// - app/s-anon: once for every signed-out reader, kept by the CDN; proxy.ts rewrites their requests there.
// So nothing here may read the request (auth(), cookies(), headers(), searchParams) except through
// `viewer` and `searchParams`, which the per-request routes pass.

/**
 * The site's header, menu and footer around a page; 404 when the site is missing or closed to this
 * viewer. `viewer` defaults to whoever is signed in.
 */
export async function SiteFrame({ siteSlug, viewer: viewerIn, children }: { siteSlug: string; viewer?: SiteViewer; children: ReactNode }) {
  if (!isSafeSlug(siteSlug)) {
    notFound();
  }

  let site;
  try {
    site = loadSite(siteSlug);
  } catch {
    notFound();
  }

  // Pages check themselves too (lib/site-page-load.ts); the menu lists only what this viewer may open.
  const viewer = viewerIn ?? (await currentSiteViewer(siteSlug));
  const now = siteNowMs();
  if (!canEnterSite(site, viewer, now)) {
    notFound();
  }
  const navigation = site.navigation.flatMap((item) => {
    const view = sitePageView(site, item.page, viewer, now);
    if (!view?.listed) return [];
    return [{ ...item, label: viewer.isTeam ? sitePageOwnLabel(site, view, now) : null }];
  });
  // The header's account link speaks the language of the page it's on. The list goes to the browser, so
  // it names only pages this viewer may know of: never a hidden one.
  const pageSlugs = ["index", ...Object.keys(site.pages ?? {}), ...site.navigation.map((i) => i.page)].filter((p) => sitePageView(site, p, viewer, now));
  const mount = publishedMount(siteSlug, site);
  const languages = Object.fromEntries(pageSlugs.map((p) => [mountedPageSlug(p, mount), sitePageLanguage(site, p)]));

  // Links here don't prefetch: each prefetch of a dynamic page is a server render, on every view of
  // every page, and most visitors never follow the header or footer links.
  return (
    <div className="site-frame min-h-screen bg-zinc-50">
      <header lang={sitePageLanguage(site, siteHomePage(site))} className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-(--site-width) flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 sm:px-6 sm:py-4">
          <Link prefetch={false} href={publicSitePath(siteSlug, siteHomePage(site))} className="text-lg font-semibold text-zinc-900 hover:underline">
            {site.title}
          </Link>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {navigation.length > 0 ? (
              <nav className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-zinc-600">
                {navigation.map((item) => {
                  const href = publicSitePath(siteSlug, item.page);
                  return (
                    <Link prefetch={false} key={`${item.page}:${item.title}`} href={href} className="inline-flex min-h-10 items-center hover:text-zinc-900 hover:underline">
                      {item.title}
                      {item.label ? (
                        <span className="ml-1.5 whitespace-nowrap align-[0.1em] text-[0.625rem] font-semibold uppercase leading-none tracking-wider text-amber-700" data-site-state-badge>
                          {item.label}
                        </span>
                      ) : null}
                    </Link>
                  );
                })}
              </nav>
            ) : null}
            <Suspense fallback={null}>
              <SiteAccountLink siteSlug={mount.mount ?? siteSlug} signedIn={Boolean(viewer.email)} languages={languages} fallback={site.language ?? "en"} />
            </Suspense>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-(--site-width) px-4 py-4 sm:px-6 sm:py-8 [&_article.lesson-mdx>h1:first-child]:mt-0">{children}</div>
      <footer className="mx-auto max-w-(--site-width) px-6 pb-10 text-xs text-zinc-500">
        Powered by{" "}
        <Link prefetch={false} href="/" className="font-medium text-zinc-600 underline-offset-2 hover:underline">
          {PLATFORM_NAME}
        </Link>
        {" · "}
        <Link prefetch={false} href="/privacy" className="underline-offset-2 hover:underline">Privacy</Link>
        {" · "}
        <Link prefetch={false} href="/terms" className="underline-offset-2 hover:underline">Terms</Link>
      </footer>
    </div>
  );
}

/** The page metadata can name a specific cover only for a page that anyone may read. */
export async function sitePageMetadata(siteSlug: string, pageSlug: string, viewer?: SiteViewer): Promise<Metadata> {
  const hit = await loadSitePageForViewer(siteSlug, pageSlug, viewer);
  if (!hit) return { title: "Not found" };
  const now = siteNowMs();
  const publicView = sitePageView(hit.site, pageSlug, SIGNED_OUT_SITE_VIEWER, now);
  const images = [publicView?.indexable ? siteOgImage(siteSlug, pageSlug) : DEFAULT_SITE_OG_IMAGE];
  const robots = hit.view.indexable ? undefined : ({ index: false, follow: false } satisfies Metadata["robots"]);
  const source = sitePageSourceOrNull(siteSlug, pageSlug);
  const description = sitePageDescription(source);
  const alternates = publicView?.indexable ? {
    ...siteSearchLinks(siteSlug, pageSlug, hit.site),
    // Feed readers find the feed from any public page; a site without dated articles has none to offer.
    ...(siteFeedPages(hit.site, now).length > 0 ? {
      types: { "application/rss+xml": [{ url: publicFeedPath(siteSlug, hit.site), title: hit.site.title }] },
    } : {}),
  } : undefined;
  // Next resolves this path against metadataBase. Never share a proxy path, query or private URL.
  const language = hit.site.pages?.[pageSlug]?.language ?? hit.site.language;
  const social = alternates ? {
    // Our own address even when `canonical` is elsewhere: a shared link should open this page.
    url: publicSitePath(siteSlug, pageSlug),
    locale: language && (language === "ru" ? "ru_RU" : "en_US"),
  } : {};
  if (pageSlug === siteHomePage(hit.site)) {
    return {
      title: hit.site.title,
      description,
      alternates,
      robots,
      openGraph: { ...social, title: hit.site.title, description, siteName: hit.site.title, type: "website", images },
      twitter: { images },
    };
  }
  const pageTitle = sitePageTitle(hit.site, pageSlug, source);
  const { date, updated } = hit.site.pages?.[pageSlug] ?? {};
  const times = { ...(date ? { publishedTime: date } : {}), ...(updated ? { modifiedTime: updated } : {}) };
  return {
    title: `${pageTitle} · ${hit.site.title}`,
    description,
    alternates,
    robots,
    // The author's site is the brand here, not the platform (the site footer credits ActivePress).
    openGraph: { ...social, title: pageTitle, description, siteName: hit.site.title, type: "article", ...times, images },
    twitter: { images },
  };
}

type ReferralParams = { ref?: string | string[]; c?: string | string[] };

/**
 * One site page ("index" for the home page) as this viewer may see it; 404 when they may not.
 * `viewer` defaults to whoever is signed in. `searchParams` (per-request routes only) counts a
 * referral link to a course's sales page (#24).
 */
export async function SitePageArticle({
  siteSlug,
  pageSlug,
  viewer,
  searchParams,
}: {
  siteSlug: string;
  pageSlug: string;
  viewer?: SiteViewer;
  searchParams?: Promise<ReferralParams>;
}) {
  const hit = await loadSitePageForViewer(siteSlug, pageSlug, viewer);
  if (!hit) notFound();
  const source = sitePageSourceOrNull(siteSlug, pageSlug);
  if (source === null) notFound();
  const path = publicSitePath(siteSlug, pageSlug);
  const previous = logicalSitePath(siteSlug, pageSlug);

  if (hit.view.locked) {
    return (
      <LockedSitePage
        title={sitePageTitle(hit.site, pageSlug, source)}
        intro={sitePageDescription(source)}
        locked={hit.view.locked}
        lockedFor={hit.lockedFor}
        signInHref={`/sign-in?redirect_url=${encodeURIComponent(path)}`}
      />
    );
  }

  // Referral links to a course's sales page (#24): counted like on /p/<course>, for that course only.
  if (searchParams && hit.view.release.state === "open") {
    const sp = await searchParams;
    await trackSalesPageReferralVisit(siteSlug, pageSlug, sp.ref, sp.c);
  }

  const language = sitePageLanguage(hit.site, pageSlug);
  const highlightPython = approvedPythonSite(siteSlug);
  const articleTaxonomy = hit.view.indexable ? loadArticleIndexTaxonomy(siteSlug, hit.site, pageSlug, source, siteNowMs()) : undefined;
  const content = await compileSitePageMdx({ siteSlug, source, pageSlug, language, signedOut: viewer !== undefined && !viewer.email, highlightPython, articleTaxonomy });

  return (
    <>
      <ArticleNavigation site={hit.site} slug={siteSlug} page={pageSlug} now={siteNowMs()} headline={sitePageTitle(hit.site, pageSlug, source)} scope={hit.viewer.inputsScope} />
      <article key={highlightPython ? `${siteSlug}/${pageSlug}/${createHash("sha256").update(source).digest("hex")}` : undefined}
        data-site-python-host={highlightPython ? "" : undefined}
        className={hasEnNotes(source) ? "lesson-mdx en-switch" : "lesson-mdx"} lang={language}>
        <SitePageStateNote view={hit.view} isTeam={hit.viewer.isTeam} ownLabel={hit.ownLabel} />
        {hasRuNotes(source) ? <RuNotesToggle className="mb-4" /> : null}
        {hasEnNotes(source) ? <EnNotesToggle className="mb-4" /> : null}
        <LegacyInputsProvider
          scope={hit.viewer.inputsScope}
          share={hit.view.indexable && hit.site.articleNavigation?.shareInputs?.includes(pageSlug) ? {
            path, language, article: createHash("sha256").update(source).digest("hex").slice(0, 32),
          } : undefined}
          legacyPath={path === previous ? legacyInputPath(path) : previous}>{content}</LegacyInputsProvider>
      </article>
      {hit.view.indexable && hit.site.articleNavigation?.pages.includes(pageSlug) && <div id="article-reader-footer" lang={language} />}
      {hit.site.articleNavigation?.index === pageSlug && <div id="article-index-footer" lang={language} />}
    </>
  );
}
