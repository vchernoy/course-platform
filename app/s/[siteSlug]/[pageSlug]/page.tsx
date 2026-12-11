import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { compileSitePageMdx } from "@/lib/mdx-site-compile";
import { loadSitePageForViewer, sitePageSourceOrNull } from "@/lib/site-page-load";
import { SitePageStateNote } from "@/components/site/SitePageStateNote";
import { LockedSitePage } from "@/components/site/LockedSitePage";
import { sitePageDescription, sitePageTitle } from "@/lib/site-page-meta";
import { isSafeSlug } from "@/lib/slug";
import { RuNotesToggle } from "@/components/theme/RuNotesToggle";
import { EnNotesToggle } from "@/components/theme/EnNotesToggle";
import { hasEnNotes, hasRuNotes } from "@/lib/ru-notes";
import { sitePageLanguage } from "@/lib/sites";
import { trackSalesPageReferralVisit } from "@/lib/referral-visit";

type Props = {
  params: Promise<{ siteSlug: string; pageSlug: string }>;
  searchParams: Promise<{ ref?: string | string[]; c?: string | string[] }>;
};


export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { siteSlug, pageSlug } = await params;
  if (pageSlug === "index") return { title: "Not found" };
  const hit = await loadSitePageForViewer(siteSlug, pageSlug);
  if (!hit) return { title: "Not found" };
  const robots = hit.view.indexable ? undefined : ({ index: false, follow: false } satisfies Metadata["robots"]);
  const source = sitePageSourceOrNull(siteSlug, pageSlug);
  const pageTitle = sitePageTitle(hit.site, pageSlug, source);
  const description = sitePageDescription(source);
  return {
    title: `${pageTitle} · ${hit.site.title}`,
    description,
    robots,
    // The author's site is the brand here, not the platform (the preview image says "Powered by ActivePress").
    openGraph: { title: pageTitle, description, siteName: hit.site.title, type: "article" },
  };
}

export default async function SitePage({ params, searchParams }: Props) {
  const { siteSlug, pageSlug } = await params;

  if (!isSafeSlug(siteSlug) || !isSafeSlug(pageSlug)) {
    notFound();
  }

  if (pageSlug === "index") {
    redirect(`/s/${siteSlug}`);
  }

  const hit = await loadSitePageForViewer(siteSlug, pageSlug);
  if (!hit) notFound();
  const source = sitePageSourceOrNull(siteSlug, pageSlug);
  if (source === null) notFound();

  if (hit.view.locked) {
    return (
      <LockedSitePage
        title={sitePageTitle(hit.site, pageSlug, source)}
        intro={sitePageDescription(source)}
        locked={hit.view.locked}
        lockedFor={hit.lockedFor}
        signInHref={`/sign-in?redirect_url=${encodeURIComponent(`/s/${siteSlug}/${pageSlug}`)}`}
      />
    );
  }

  // Referral links to a course's sales page (#24): counted like on /p/<course>, for that course only.
  if (hit.view.release.state === "open") {
    const sp = await searchParams;
    await trackSalesPageReferralVisit(siteSlug, pageSlug, sp.ref, sp.c);
  }

  const content = await compileSitePageMdx({ siteSlug, source, pageSlug, language: sitePageLanguage(hit.site, pageSlug) });

  return (
    <article className={hasEnNotes(source) ? "lesson-mdx en-switch" : "lesson-mdx"} lang={sitePageLanguage(hit.site, pageSlug)}>
      <SitePageStateNote view={hit.view} isTeam={hit.viewer.isTeam} ownLabel={hit.ownLabel} />
      {hasRuNotes(source) ? <RuNotesToggle className="mb-4" /> : null}
      {hasEnNotes(source) ? <EnNotesToggle className="mb-4" /> : null}
      {content}
    </article>
  );
}
