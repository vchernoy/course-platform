import { auth } from "@clerk/nextjs/server";
import { canAdminAccessSite } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import type { SiteViewer } from "@/lib/site-access";

/** The current viewer of a site: anonymous visitors cost no Clerk lookup. */
export async function currentSiteViewer(siteSlug: string): Promise<SiteViewer> {
  const { userId } = await auth();
  if (!userId) return { isTeam: false };
  const email = await getCurrentUserEmail();
  return { email, isTeam: canAdminAccessSite(email, siteSlug) };
}
