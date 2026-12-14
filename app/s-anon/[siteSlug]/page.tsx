import type { Metadata } from "next";
import { SitePageArticle, sitePageMetadata } from "@/components/site/site-routes";
import { SIGNED_OUT_SITE_VIEWER } from "@/lib/site-access";

// The site's home page for signed-out readers, cached by the CDN (see ./layout.tsx).

export const revalidate = 600;
export const dynamic = "error";

export async function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ siteSlug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { siteSlug } = await params;
  return sitePageMetadata(siteSlug, "index", SIGNED_OUT_SITE_VIEWER, true);
}

export default async function SignedOutSiteIndexPage({ params }: Props) {
  const { siteSlug } = await params;
  return <SitePageArticle siteSlug={siteSlug} pageSlug="index" viewer={SIGNED_OUT_SITE_VIEWER} />;
}
