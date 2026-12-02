import { OG_SIZE, sitePageCard } from "@/lib/og-card";

export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "Page preview";

export default async function Image({ params }: { params: Promise<{ siteSlug: string; pageSlug: string }> }) {
  const { siteSlug, pageSlug } = await params;
  return sitePageCard(siteSlug, pageSlug);
}
