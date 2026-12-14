import type { ReactNode } from "react";
import { SiteFrame } from "@/components/site/site-routes";
import { SIGNED_OUT_SITE_VIEWER } from "@/lib/site-access";

// /s/<site>[/<page>] for every signed-out reader at once (#257): rendered once, kept by the CDN and
// re-rendered within `revalidate`. proxy.ts rewrites signed-out requests here (and 404s this path
// when asked for directly); signed-in readers and referral links stay on app/s, per request.
// Nothing under this folder may read the request: `dynamic = "error"` fails the render if it does.

export const revalidate = 600;
export const dynamic = "error";

export async function generateStaticParams() {
  return [];
}

type Props = {
  children: ReactNode;
  params: Promise<{ siteSlug: string }>;
};

export default async function SignedOutSiteLayout({ children, params }: Props) {
  const { siteSlug } = await params;
  return (
    <SiteFrame siteSlug={siteSlug} viewer={SIGNED_OUT_SITE_VIEWER}>
      {children}
    </SiteFrame>
  );
}
