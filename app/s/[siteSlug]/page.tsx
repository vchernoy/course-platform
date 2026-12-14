import type { Metadata } from "next";
import { SitePageArticle, sitePageMetadata } from "@/components/site/site-routes";

type Props = {
  params: Promise<{ siteSlug: string }>;
  searchParams: Promise<{ ref?: string | string[]; c?: string | string[] }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { siteSlug } = await params;
  return sitePageMetadata(siteSlug, "index");
}

export default async function SiteIndexPage({ params, searchParams }: Props) {
  const { siteSlug } = await params;
  return <SitePageArticle siteSlug={siteSlug} pageSlug="index" searchParams={searchParams} />;
}
