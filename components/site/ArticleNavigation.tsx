import Link from "next/link";
import { sitePageView, SIGNED_OUT_SITE_VIEWER } from "@/lib/site-access";
import { publicSitePath, siteHomePage } from "@/lib/site-mount";
import { sitePageLanguage, type SiteMeta } from "@/lib/sites";
import { CopyPageLink } from "./CopyPageLink";

export function ArticleNavigation({ site, slug, page, now }: { site: SiteMeta; slug: string; page: string; now: number }) {
  const group = site.articleNavigation;
  if (!group?.pages.includes(page)) return null;
  const home = siteHomePage(site);
  const visible = (id: string) => sitePageView(site, id, SIGNED_OUT_SITE_VIEWER, now)?.indexable;
  if (!visible(page) || !visible(group.index) || !visible(home)) return null;
  const language = sitePageLanguage(site, page);
  const ru = language === "ru";
  const label = site.navigation.find(item => item.page === group.index)?.title;
  return (
    <div lang={language} className="mb-2 flex flex-wrap items-center justify-between gap-x-2 text-sm text-zinc-600">
      <nav aria-label={ru ? "Путь к статье" : "Breadcrumb"} className="flex flex-wrap items-center gap-x-2">
        <Link prefetch={false} className="inline-flex min-h-10 items-center hover:underline" href={publicSitePath(slug, home)}>{ru ? "Главная" : "Home"}</Link>
        <span aria-hidden="true">/</span>
        <Link prefetch={false} className="inline-flex min-h-10 items-center hover:underline" href={publicSitePath(slug, group.index)}>{label}</Link>
      </nav>
      <CopyPageLink key={page} path={publicSitePath(slug, page)} language={language} />
    </div>
  );
}
