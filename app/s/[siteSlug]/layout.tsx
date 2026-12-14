import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Suspense } from "react";
import { SiteAccountLink } from "@/components/site/SiteAccountLink";
import { loadSite, sitePageLanguage } from "@/lib/sites";
import { canEnterSite, siteNowMs, sitePageOwnLabel, sitePageView } from "@/lib/site-access";
import { currentSiteViewer } from "@/lib/site-viewer";
import { isSafeSlug } from "@/lib/slug";
import { PLATFORM_NAME } from "@/lib/brand";

type Props = {
  children: ReactNode;
  params: Promise<{ siteSlug: string }>;
};

export default async function SiteLayout({ children, params }: Props) {
  const { siteSlug } = await params;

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
  const viewer = await currentSiteViewer(siteSlug);
  const now = siteNowMs();
  if (!canEnterSite(site, viewer, now)) {
    notFound();
  }
  const navigation = site.navigation.flatMap((item) => {
    const view = sitePageView(site, item.page, viewer, now);
    if (!view?.listed) return [];
    return [{ ...item, label: viewer.isTeam ? sitePageOwnLabel(site, view, now) : null }];
  });
  // The header's account link speaks the language of the page it's on.
  const pageSlugs = new Set(["index", ...Object.keys(site.pages ?? {}), ...site.navigation.map((i) => i.page)]);
  const languages = Object.fromEntries([...pageSlugs].map((p) => [p, sitePageLanguage(site, p)]));

  // Links here don't prefetch: each prefetch of a dynamic page is a server render, on every view of
  // every page, and most visitors never follow the header or footer links.
  return (
    <div className="min-h-screen bg-zinc-50">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <Link prefetch={false} href={`/s/${siteSlug}`} className="text-lg font-semibold text-zinc-900 hover:underline">
            {site.title}
          </Link>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {navigation.length > 0 ? (
              <nav className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-zinc-600">
                {navigation.map((item) => {
                  const href =
                    item.page === "index" ? `/s/${siteSlug}` : `/s/${siteSlug}/${item.page}`;
                  return (
                    <Link prefetch={false} key={`${item.page}:${item.title}`} href={href} className="hover:text-zinc-900">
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
              <SiteAccountLink siteSlug={siteSlug} signedIn={Boolean(viewer.email)} languages={languages} fallback={site.language ?? "en"} />
            </Suspense>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-3xl px-6 py-10">{children}</div>
      <footer className="mx-auto max-w-3xl px-6 pb-10 text-xs text-zinc-500">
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
