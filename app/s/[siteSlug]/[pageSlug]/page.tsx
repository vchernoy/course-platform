import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { SitePageArticle, sitePageMetadata } from "@/components/site/site-routes";
import { isSafeSlug } from "@/lib/slug";

type Props = {
  params: Promise<{ siteSlug: string; pageSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { siteSlug, pageSlug } = await params;
  if (pageSlug === "index") return { title: "Not found" };
  return sitePageMetadata(siteSlug, pageSlug);
}

export default async function SitePage({ params, searchParams }: Props) {
  const { siteSlug, pageSlug } = await params;

  if (!isSafeSlug(siteSlug) || !isSafeSlug(pageSlug)) {
    notFound();
  }

  if (pageSlug === "index") {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(await searchParams)) {
      if (value !== undefined) for (const item of [value].flat()) query.append(key, item);
    }
    redirect(`/s/${siteSlug}${query.size ? "?" + query : ""}`);
  }

  return <SitePageArticle siteSlug={siteSlug} pageSlug={pageSlug} searchParams={searchParams} />;
}
