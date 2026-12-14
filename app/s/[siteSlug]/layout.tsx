import type { ReactNode } from "react";
import { SiteFrame } from "@/components/site/site-routes";

// Per request, for whoever is signed in. Signed-out readers get the CDN-cached copy (app/s-anon, proxy.ts).

type Props = {
  children: ReactNode;
  params: Promise<{ siteSlug: string }>;
};

export default async function SiteLayout({ children, params }: Props) {
  const { siteSlug } = await params;
  return <SiteFrame siteSlug={siteSlug}>{children}</SiteFrame>;
}
