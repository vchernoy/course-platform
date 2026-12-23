import { siteNowMs } from "@/lib/site-access";
import { siteFeedXml } from "@/lib/site-feed";

// A site's RSS feed (lib/site-feed.ts): the same for every reader, so it is cached like the pages for
// signed-out readers (app/s-anon) and must not read the request. A mounted site's feed is asked for at
// /s/<site>/<section>/feed.xml, which proxy.ts sends here.

export const revalidate = 600;
export const dynamic = "error";

export async function generateStaticParams() {
  return [];
}

export async function GET(_request: Request, { params }: { params: Promise<{ siteSlug: string }> }) {
  const { siteSlug } = await params;
  const xml = siteFeedXml(siteSlug, siteNowMs());
  if (xml === null) return new Response("Not found", { status: 404 });
  return new Response(xml, { headers: { "content-type": "application/rss+xml; charset=utf-8" } });
}
