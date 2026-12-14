import { OG_SIZE, sitePageCard } from "@/lib/og-card";

export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "Page preview";
// The card depends only on the content (fixed per deploy) and on pages opening on schedule: render it
// once an hour at most instead of on every request from a crawler or chat preview.
export const revalidate = 3600;
// No paths at build time; each is rendered on its first request and then cached (ISR).
export async function generateStaticParams() {
  return [];
}

export default async function Image({ params }: { params: Promise<{ siteSlug: string; pageSlug: string }> }) {
  const { siteSlug, pageSlug } = await params;
  return sitePageCard(siteSlug, pageSlug);
}
