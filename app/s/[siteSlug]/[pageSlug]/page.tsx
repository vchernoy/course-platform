import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { compileSitePageMdx } from "@/lib/mdx-site-compile";
import { loadSitePageForViewer, sitePageSourceOrNull } from "@/lib/site-page-load";
import { SitePageStateNote } from "@/components/site/SitePageStateNote";
import { isSafeSlug } from "@/lib/slug";
import { RuNotesToggle } from "@/components/theme/RuNotesToggle";
import { hasRuNotes } from "@/lib/ru-notes";

type Props = {
  params: Promise<{ siteSlug: string; pageSlug: string }>;
};

function pageTitleForMeta(siteTitle: string, pageSlug: string, navigation: { title: string; page: string }[]) {
  const hit = navigation.find((n) => n.page === pageSlug);
  if (hit) return `${hit.title} · ${siteTitle}`;
  return `${pageSlug} · ${siteTitle}`;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { siteSlug, pageSlug } = await params;
  if (pageSlug === "index") return { title: "Not found" };
  const hit = await loadSitePageForViewer(siteSlug, pageSlug);
  if (!hit) return { title: "Not found" };
  const robots = hit.view.indexable ? undefined : ({ index: false, follow: false } satisfies Metadata["robots"]);
  return { title: pageTitleForMeta(hit.site.title, pageSlug, hit.site.navigation), robots };
}

export default async function SitePage({ params }: Props) {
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

  const content = await compileSitePageMdx({ siteSlug, source });

  return (
    <article className="lesson-mdx">
      <SitePageStateNote view={hit.view} isTeam={hit.viewer.isTeam} ownLabel={hit.ownLabel} />
      {hasRuNotes(source) ? <RuNotesToggle className="mb-4" /> : null}
      {content}
    </article>
  );
}
