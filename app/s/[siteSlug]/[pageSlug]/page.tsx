import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { SitePageArticle, sitePageMetadata } from "@/components/site/site-routes";
import { isSafeSlug } from "@/lib/slug";

type Props = {
  params: Promise<{ siteSlug: string; pageSlug: string }>;
  searchParams: Promise<{ ref?: string | string[]; c?: string | string[] }>;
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
    redirect(`/s/${siteSlug}`);
  }

  return <SitePageArticle siteSlug={siteSlug} pageSlug={pageSlug} searchParams={searchParams} />;
}
