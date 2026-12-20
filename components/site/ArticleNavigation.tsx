import Link from "next/link";
import { PLATFORM_URL } from "@/lib/brand";
import { sitePageView, SIGNED_OUT_SITE_VIEWER } from "@/lib/site-access";
import { publicSitePath, siteHomePage } from "@/lib/site-mount";
import { sitePageLanguage, type SiteMeta } from "@/lib/sites";
import { CopyPageLink } from "./CopyPageLink";

export function ArticleNavigation({ site, slug, page, now, headline }: {
  site: SiteMeta;
  slug: string;
  page: string;
  now: number;
  headline: string;
}) {
  const group = site.articleNavigation;
  if (!group?.pages.includes(page)) return null;
  const home = siteHomePage(site);
  const visible = (id: string) => sitePageView(site, id, SIGNED_OUT_SITE_VIEWER, now)?.indexable;
  if (!visible(page) || !visible(group.index) || !visible(home)) return null;
  const language = sitePageLanguage(site, page);
  const ru = language === "ru";
  const label = site.navigation.find(item => item.page === group.index)?.title;
  const homeLabel = ru ? "Главная" : "Home";
  const base = (process.env.SITE_URL || PLATFORM_URL).replace(/\/+$/, "");
  const url = (id: string) => base + publicSitePath(slug, id);
  const structured = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Article", headline, url: url(page), mainEntityOfPage: url(page),
        inLanguage: site.pages?.[page]?.language ?? site.language,
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: ([[home, homeLabel], [group.index, label], [page, headline]] as const).map(([id, name], i) => ({
          "@type": "ListItem", position: i + 1, name, item: url(id),
        })),
      },
    ],
  };
  return (
    <div lang={language} className="mb-2 flex flex-wrap items-center justify-between gap-x-2 text-sm text-zinc-600">
      {/* Keep author text inside JSON even when a heading contains a literal closing script tag. */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(structured).replace(/</g, "\\u003c") }} />
      <nav aria-label={ru ? "Путь к статье" : "Breadcrumb"} className="flex flex-wrap items-center gap-x-2">
        <Link prefetch={false} className="inline-flex min-h-10 items-center hover:underline" href={publicSitePath(slug, home)}>{homeLabel}</Link>
        <span aria-hidden="true">/</span>
        <Link prefetch={false} className="inline-flex min-h-10 items-center hover:underline" href={publicSitePath(slug, group.index)}>{label}</Link>
      </nav>
      <CopyPageLink key={page} path={publicSitePath(slug, page)} language={language} />
    </div>
  );
}
