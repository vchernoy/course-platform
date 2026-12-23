import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { OutlineEditor } from "@/components/admin/OutlineEditor";
import { canAdminPublishOffering } from "@/lib/admin-auth";
import { loadOutline } from "@/lib/admin-outline";
import { getCurrentUserEmail } from "@/lib/authz";
import { contentChangesBlockedReason } from "@/lib/drafts/content-changes";
import { loadOffering } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";

type Props = { params: Promise<{ offeringSlug: string }> };

export const metadata: Metadata = { title: "Outline · Admin", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/** Owners: a course's lessons and pages, their titles, order and what is hidden (lib/admin-outline.ts). */
export default async function AdminOutlinePage({ params }: Props) {
  const { offeringSlug } = await params;
  if (!isSafeSlug(offeringSlug)) notFound();
  if (!canAdminPublishOffering(await getCurrentUserEmail(), offeringSlug)) forbidden();
  let title: string;
  let loaded: ReturnType<typeof loadOutline>;
  try {
    title = loadOffering(offeringSlug).title;
    loaded = loadOutline(offeringSlug);
  } catch {
    notFound();
  }
  const blocked = contentChangesBlockedReason("offerings", offeringSlug);

  return (
    <main>
      <p className="text-sm text-zinc-500">
        <Link href={`/admin/offerings/${offeringSlug}`} className="underline-offset-2 hover:underline">
          {title}
        </Link>{" "}
        / Outline
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">Outline</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        Add lessons and pages, rename, hide and reorder them, then save everything at once. New lessons and pages are hidden: students
        see nothing of them until you clear Hidden here. To take something away from students, hide it; its text, students&apos; marks
        and saved values stay. The text of a page is changed with Edit draft on the course&apos;s page.
      </p>
      <div className="mt-6">
        {blocked ? <p className="text-sm text-zinc-600">{blocked}</p> : <OutlineEditor offeringSlug={offeringSlug} outline={loaded.outline} hash={loaded.hash} />}
      </div>
    </main>
  );
}
