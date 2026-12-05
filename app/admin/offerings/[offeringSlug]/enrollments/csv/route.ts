import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { loadAllEnrollmentRecords, loadHouseholds } from "@/lib/enrollment-records";
import { enrollmentReport, paidRowsCsv } from "@/lib/enrollments-report";
import { isSafeSlug } from "@/lib/slug";
import { loadManualStudentsForCustomer, todayUtc } from "@/lib/students";

/** Payments of one offering as CSV. Owners only, like the page. */
export async function GET(_request: Request, { params }: { params: Promise<{ offeringSlug: string }> }) {
  const { offeringSlug } = await params;
  if (!isSafeSlug(offeringSlug)) return new Response("Not found", { status: 404 });
  if (!canAdminSeeEnrollments(await getCurrentUserEmail(), offeringSlug)) return new Response("Forbidden", { status: 403 });
  const customer = customerOfOffering(offeringSlug);
  if (!customer) return new Response("Not found", { status: 404 });
  const report = enrollmentReport(offeringSlug, loadAllEnrollmentRecords(customer), loadManualStudentsForCustomer(customer), todayUtc(), loadHouseholds(customer));
  return new Response(paidRowsCsv(report.paid), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${offeringSlug}-enrollments.csv"`,
      "cache-control": "private, no-store",
    },
  });
}
