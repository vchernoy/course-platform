import type { ReactNode } from "react";
import { ContentFileProblem } from "@/components/admin/ContentFileProblem";
import { canAdminAccessSite } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { contentFileProblem } from "@/lib/content-file-problem";
import { isSafeSlug } from "@/lib/slug";

type Props = { params: Promise<{ siteSlug: string }>; children: ReactNode };

/** Every admin page of a site is "not found" while its site.yaml is refused, so its team is told why here. The pages check access themselves. */
export default async function AdminSiteLayout({ params, children }: Props) {
  const { siteSlug } = await params;
  const mayKnow = isSafeSlug(siteSlug) && canAdminAccessSite(await getCurrentUserEmail(), siteSlug);
  const problem = mayKnow ? contentFileProblem("sites", siteSlug) : null;
  if (!problem) return children;
  return (
    <main>
      <h1 className="text-2xl font-bold tracking-tight text-zinc-900">{siteSlug}</h1>
      <ContentFileProblem kind="site" problem={problem} />
    </main>
  );
}
