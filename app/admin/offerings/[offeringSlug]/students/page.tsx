import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { studentsResultText } from "@/lib/admin-messages";
import { personId } from "@/lib/course-log";
import { enrollmentsWritable } from "@/lib/enrollment-writer";
import { householdSeats, RELATION_LABEL, RELATIONS } from "@/lib/household";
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
  const raw = (await searchParams) ?? {};
  for (const [k, v] of Object.entries(raw)) if (typeof v === "string") query.set(k, v);
  const one = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : undefined);
  const result = studentsResultText({ access: one("access"), welcome: one("welcome"), household: one("household"), credit: one("credit"), discount: one("discount") });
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
  const relations = householdSeats(offering) > 0 ? RELATIONS.map((r) => ({ value: r, label: RELATION_LABEL[r] })) : [];
  const recordIds = Object.fromEntries(rows.filter((r) => r.offering === offeringSlug).map((r) => [r.email, personId(r.email)]));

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
        the page keeps your filters so you can share the view. Tick people to act on them: give or extend access, add a household
        member, give a credit or a personal discount, find a payment to refund in Stripe. Closing or moving access and the full history
        are on{" "}
        <Link href={`/admin/offerings/${offeringSlug}/enrollments#access`} className="underline underline-offset-2">
          Enrollments
        </Link>
        . Data as of the last deploy (changes from the last ~15 minutes may not show yet). Only owners can see this page.
      </p>
      {result ? (
        <p id="result" role="status" className="mt-4 max-w-3xl rounded bg-zinc-100 px-3 py-2 text-sm text-zinc-800" data-students-result>
          {result}
        </p>
      ) : null}
      <div className="mt-6">
        <StudentsTable
          rows={rows}
          current={offeringSlug}
          titles={titles}
          initialSearch={query.toString()}
          actions={{ currentTitle: offering.title, currency: offering.enrollment?.currency ?? "usd", writable: enrollmentsWritable(customer), relations, recordIds }}
        />
      </div>
    </main>
  );
}
