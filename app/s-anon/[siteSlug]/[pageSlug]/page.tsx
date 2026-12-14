import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SitePageArticle, sitePageMetadata } from "@/components/site/site-routes";
import { SIGNED_OUT_SITE_VIEWER } from "@/lib/site-access";
import { isSafeSlug } from "@/lib/slug";

// A site page for signed-out readers, cached by the CDN (see ../layout.tsx). /s/<site>/index isn't
// rewritten here (proxy.ts): app/s redirects it to /s/<site>.

export const revalidate = 600;
export const dynamic = "error";

export async function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ siteSlug: string; pageSlug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { siteSlug, pageSlug } = await params;
  if (pageSlug === "index") return { title: "Not found" };
  return sitePageMetadata(siteSlug, pageSlug, SIGNED_OUT_SITE_VIEWER, true);
}

export default async function SignedOutSitePage({ params }: Props) {
  const { siteSlug, pageSlug } = await params;
  if (!isSafeSlug(siteSlug) || !isSafeSlug(pageSlug) || pageSlug === "index") {
    notFound();
  }
  return <SitePageArticle siteSlug={siteSlug} pageSlug={pageSlug} viewer={SIGNED_OUT_SITE_VIEWER} />;
}
