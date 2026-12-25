import { auth } from "@clerk/nextjs/server";
import { canAdminAccessSite } from "@/lib/admin-auth";
import { getCurrentPerson } from "@/lib/authz";
import { readerScope } from "@/lib/reader-scope";
import type { SiteViewer } from "@/lib/site-access";

/** The current viewer of a site: anonymous visitors cost no Clerk lookup. */
export async function currentSiteViewer(siteSlug: string): Promise<SiteViewer> {
  const { userId } = await auth();
  if (!userId) return { isTeam: false };
  const { email, name } = await getCurrentPerson();
  return { email, ...(name ? { name } : {}), isTeam: canAdminAccessSite(email, siteSlug), inputsScope: readerScope(userId) };
}
