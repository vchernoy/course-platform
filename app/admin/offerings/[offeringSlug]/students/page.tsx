import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { loadOffering } from "@/lib/offerings";
import { loadRoster } from "@/lib/roster-load";
import { isSafeSlug } from "@/lib/slug";
import { StudentsTable } from "@/components/admin/StudentsTable";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Students · Admin", robots: { index: false, follow: false } };

type Props = { params: Promise<{ offeringSlug: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> };

/** Owners only: everyone with a way into this customer's courses, one row each, with filters (#167). */
export default async function AdminStudentsPage({ params, searchParams }: Props) {
  const { offeringSlug } = await params;
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries((await searchParams) ?? {})) if (typeof v === "string") query.set(k, v);
  if (!isSafeSlug(offeringSlug)) notFound();
  const viewer = await getCurrentUserEmail();
  if (!canAdminSeeEnrollments(viewer, offeringSlug)) forbidden();
  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    notFound();
  }
  const customer = customerOfOffering(offeringSlug);
  if (!customer) notFound();
  const { rows, titles } = loadRoster(customer, viewer);

  return (
    <main>
      <p className="text-sm text-zinc-500">
        <Link href={`/admin/offerings/${offeringSlug}`} className="underline-offset-2 hover:underline">
          {offering.title}
        </Link>{" "}
        / Students
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">Students</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        Everyone with a way into your courses, one row each: paid, added by hand, household members, credits and students.yaml. It starts
        with this course&apos;s active students; the chips filter (any chip within a row of chips, all rows together), and the address of
        the page keeps your filters so you can share the view. To change someone&apos;s access, use{" "}
        <Link href={`/admin/offerings/${offeringSlug}/enrollments#access`} className="underline underline-offset-2">
          Enrollments
        </Link>{" "}
        for now. Data as of the last deploy (changes from the last ~15 minutes may not show yet). Only owners can see this page.
      </p>
      <div className="mt-6">
        <StudentsTable rows={rows} current={offeringSlug} titles={titles} initialSearch={query.toString()} />
      </div>
    </main>
  );
}
