import { OG_CONTENT_TYPE, OG_SIZE, sitePageCard } from "@/lib/og-card";

export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const alt = "Page preview";
// The card depends only on the content (fixed per deploy, and a deploy starts a fresh cache) and on
// pages opening on schedule: render it once a day at most instead of on every request from a crawler
// or chat preview. A page that opens on schedule may keep the platform card for up to a day.
export const revalidate = 86400;
// No paths at build time; each is rendered on its first request and then cached (ISR).
export async function generateStaticParams() {
  return [];
}

export default async function Image({ params }: { params: Promise<{ siteSlug: string; pageSlug: string }> }) {
  const { siteSlug, pageSlug } = await params;
  return sitePageCard(siteSlug, pageSlug);
}
