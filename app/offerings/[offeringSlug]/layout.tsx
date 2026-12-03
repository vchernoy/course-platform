import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { CourseSidebar } from "@/components/course/CourseSidebar";
import { DevStudentsYamlNote } from "@/components/DevStudentsYamlNote";
import { PortalHeader } from "@/components/portal/PortalHeader";
import { ViewAsBar } from "@/components/ViewAsBar";
import { getCurrentUserEmail, loadOfferingForViewer, requireOfferingAccess } from "@/lib/authz";
import { pagesOf } from "@/lib/progress";
import { currentProgress } from "@/lib/progress-store";
import { isSafeSlug } from "@/lib/slug";

type Props = {
  children: ReactNode;
  params: Promise<{ offeringSlug: string }>;
};

export default async function OfferingLayout({ children, params }: Props) {
  const { offeringSlug } = await params;

  if (!isSafeSlug(offeringSlug)) {
    notFound();
  }

  let offering;
  try {
    ({ offering } = await loadOfferingForViewer(offeringSlug));
  } catch {
    notFound();
  }

  const email = await getCurrentUserEmail();
  // Forbidden, or for an editor previewing as a visitor, a redirect to the public page.
  await requireOfferingAccess(offeringSlug);

  return (
    <>
      <PortalHeader email={email} activeNav="offering" />
      <ViewAsBar offeringSlug={offeringSlug} returnPath={`/offerings/${offeringSlug}`} />
      <div className="min-h-screen bg-zinc-50 lg:flex">
        <CourseSidebar course={offering} courseSlug={offeringSlug} donePages={pagesOf(await currentProgress(), offeringSlug)} />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex-1">{children}</div>
          <DevStudentsYamlNote />
        </div>
      </div>
    </>
  );
}
