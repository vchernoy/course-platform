import type { ReactNode } from "react";
import { ContentFileProblem } from "@/components/admin/ContentFileProblem";
import { canAdminAccessOffering } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { contentFileProblem } from "@/lib/content-file-problem";
import { isSafeSlug } from "@/lib/slug";

type Props = { params: Promise<{ offeringSlug: string }>; children: ReactNode };

/** Every admin page of a course is "not found" while its offering.yaml is refused, so its team is told why here. The pages check access themselves. */
export default async function AdminOfferingLayout({ params, children }: Props) {
  const { offeringSlug } = await params;
  const mayKnow = isSafeSlug(offeringSlug) && canAdminAccessOffering(await getCurrentUserEmail(), offeringSlug);
  const problem = mayKnow ? contentFileProblem("offerings", offeringSlug) : null;
  if (!problem) return children;
  return (
    <main>
      <h1 className="text-2xl font-bold tracking-tight text-zinc-900">{offeringSlug}</h1>
      <ContentFileProblem kind="course" problem={problem} />
    </main>
  );
}
