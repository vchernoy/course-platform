import { legacySiteOgRedirect } from "@/lib/site-og-images";

export async function GET(_request: Request, { params }: { params: Promise<{ siteSlug: string; pageSlug: string }> }) {
  const { siteSlug, pageSlug } = await params;
  return legacySiteOgRedirect(siteSlug, pageSlug);
}
