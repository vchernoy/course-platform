import { legacySiteOgRedirect } from "@/lib/site-og-images";

export async function GET(_request: Request, { params }: { params: Promise<{ siteSlug: string }> }) {
  const { siteSlug } = await params;
  return legacySiteOgRedirect(siteSlug, "index");
}
