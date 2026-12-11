import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { compileSitePageMdx } from "@/lib/mdx-site-compile";
import { loadSitePageForViewer, sitePageSourceOrNull } from "@/lib/site-page-load";
import { SitePageStateNote } from "@/components/site/SitePageStateNote";
import { LockedSitePage } from "@/components/site/LockedSitePage";
import { sitePageDescription, sitePageTitle } from "@/lib/site-page-meta";
import { RuNotesToggle } from "@/components/theme/RuNotesToggle";
import { EnNotesToggle } from "@/components/theme/EnNotesToggle";
import { hasEnNotes, hasRuNotes } from "@/lib/ru-notes";
import { sitePageLanguage } from "@/lib/sites";
import { trackSalesPageReferralVisit } from "@/lib/referral-visit";

type Props = {
  params: Promise<{ siteSlug: string }>;
  searchParams: Promise<{ ref?: string | string[]; c?: string | string[] }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { siteSlug } = await params;
  const hit = await loadSitePageForViewer(siteSlug, "index");
  if (!hit) return { title: "Not found" };
  const robots = hit.view.indexable ? undefined : ({ index: false, follow: false } satisfies Metadata["robots"]);
  const description = sitePageDescription(sitePageSourceOrNull(siteSlug, "index"));
  return {
    title: hit.site.title,
    description,
    robots,
    openGraph: { title: hit.site.title, description, siteName: hit.site.title, type: "website" },
  };
}

export default async function SiteIndexPage({ params, searchParams }: Props) {
  const { siteSlug } = await params;
  const hit = await loadSitePageForViewer(siteSlug, "index");
  if (!hit) notFound();
  const source = sitePageSourceOrNull(siteSlug, "index");
  if (source === null) notFound();

  if (hit.view.locked) {
    return (
      <LockedSitePage
        title={sitePageTitle(hit.site, "index", source)}
        intro={sitePageDescription(source)}
        locked={hit.view.locked}
        lockedFor={hit.lockedFor}
        signInHref={`/sign-in?redirect_url=${encodeURIComponent(`/s/${siteSlug}`)}`}
      />
    );
  }

  // Referral links to a course's sales page (#24): counted like on /p/<course>, for that course only.
  if (hit.view.release.state === "open") {
    const sp = await searchParams;
    await trackSalesPageReferralVisit(siteSlug, "index", sp.ref, sp.c);
  }

  const content = await compileSitePageMdx({ siteSlug, source, pageSlug: "index", language: sitePageLanguage(hit.site, "index") });

  return (
    <article className={hasEnNotes(source) ? "lesson-mdx en-switch" : "lesson-mdx"} lang={sitePageLanguage(hit.site, "index")}>
      <SitePageStateNote view={hit.view} isTeam={hit.viewer.isTeam} ownLabel={hit.ownLabel} />
      {hasRuNotes(source) ? <RuNotesToggle className="mb-4" /> : null}
      {hasEnNotes(source) ? <EnNotesToggle className="mb-4" /> : null}
      {content}
    </article>
  );
}
