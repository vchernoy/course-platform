import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { CodeLinksSection } from "@/components/admin/enrollments/CodeLinksSection";
import { CreditsSection } from "@/components/admin/enrollments/CreditsSection";
import { DiscountsSection } from "@/components/admin/enrollments/DiscountsSection";
import { DiscountUseSection } from "@/components/admin/enrollments/DiscountUseSection";
import { EnrollmentsHeading } from "@/components/admin/enrollments/EnrollmentsHeading";
import { EnrollmentTotals } from "@/components/admin/enrollments/EnrollmentTotals";
import { HouseholdMembersSection } from "@/components/admin/enrollments/HouseholdMembersSection";
import { ManualStudentsSection } from "@/components/admin/enrollments/ManualStudentsSection";
import { PaymentsSection } from "@/components/admin/enrollments/PaymentsSection";
import { StudentAccessSection } from "@/components/admin/enrollments/StudentAccessSection";
import { accessChangeRows } from "@/lib/access-change-rows";
import { latestAccessChanges } from "@/lib/access-changes";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { loadCodeLinkRows } from "@/lib/code-link-rows-load";
import { customerOfOffering } from "@/lib/content-roots";
import { creditsGivenFor } from "@/lib/credits";
import { loadDiscountRows } from "@/lib/discount-rows-load";
import { loadAccessChanges, loadAccountNames, loadAllEnrollmentRecords, loadCredits, loadHouseholds, usedCreditIds } from "@/lib/enrollment-records";
import { enrollmentTotals } from "@/lib/enrollment-totals";
import { enrollmentsWritable } from "@/lib/enrollment-writer";
import { enrollmentReport } from "@/lib/enrollments-report";
import { householdSeats } from "@/lib/household";
import { rewardsEndedByRequests } from "@/lib/household-ended-rewards";
import { hostedHouseholdsOf } from "@/lib/household-hosted";
import { loadOffering } from "@/lib/offerings";
import { loadPastStudents } from "@/lib/past-students";
import { personNames } from "@/lib/person-names";
import { isSafeSlug } from "@/lib/slug";
import { loadManualStudentsForCustomer, loadStudentsForCustomer, todayUtc } from "@/lib/students";

type Props = { params: Promise<{ offeringSlug: string }>; searchParams?: Promise<{ household?: string | string[]; credit?: string; access?: string; welcome?: string; discount?: string }> };

export const metadata: Metadata = { title: "Enrollments · Admin", robots: { index: false, follow: false } };

/** Owners only: who bought this offering, for how much, with which discounts; refunds; manual students. */
export default async function AdminEnrollmentsPage({ params, searchParams }: Props) {
  const { offeringSlug } = await params;
  const query = (await searchParams) ?? {};
  if (!isSafeSlug(offeringSlug)) notFound();
  const admin = await getCurrentUserEmail();
  if (!canAdminSeeEnrollments(admin, offeringSlug)) forbidden();
  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    notFound();
  }
  const customer = customerOfOffering(offeringSlug);
  if (!customer) notFound();

  const records = loadAllEnrollmentRecords(customer);
  const names = personNames(records, loadPastStudents(customer), loadAccountNames(customer));
  const report = enrollmentReport(offeringSlug, records, loadManualStudentsForCustomer(customer), todayUtc(), loadHouseholds(customer));
  const endsRewards = rewardsEndedByRequests(customer, offeringSlug, admin, report.paid, records);
  const codeLinks = await loadCodeLinkRows(offeringSlug, records);
  const usedCredits = usedCreditIds(customer);
  const credits = creditsGivenFor(loadCredits(customer), offeringSlug);
  const writable = enrollmentsWritable(customer);
  const discounts = await loadDiscountRows(customer, offeringSlug);
  const changes = loadAccessChanges(customer);
  const latestChanges = latestAccessChanges(changes);
  const effective = loadStudentsForCustomer(customer);
  const today = todayUtc();
  const hosted = hostedHouseholdsOf(customer, offeringSlug, today);
  const seats = householdSeats(offering);

  return (
    <main>
      <EnrollmentsHeading offering={offeringSlug} title={offering.title} />
      <EnrollmentTotals totals={enrollmentTotals(report, hosted)} />
      <PaymentsSection
        offering={offeringSlug}
        payments={report.paid}
        disputed={report.counts.disputed}
        repeatBuyers={report.repeatBuyers}
        seats={seats}
        names={names}
        endsRewards={endsRewards}
        latestChanges={latestChanges}
      />
      <HouseholdMembersSection
        offering={offeringSlug}
        seats={seats}
        requests={report.householdRequests}
        hosted={hosted}
        names={names}
        result={typeof query.household === "string" ? query.household : undefined}
      />
      <DiscountUseSection discounts={report.byDiscount} />
      <DiscountsSection
        offering={offeringSlug}
        currency={offering.enrollment?.currency ?? "usd"}
        rows={discounts.rows}
        error={discounts.error}
        names={names}
        writable={writable}
        result={query.discount}
      />
      <CodeLinksSection offering={offeringSlug} rows={codeLinks.rows} counted={codeLinks.counted} />
      <ManualStudentsSection students={report.manual} names={names} />
      <StudentAccessSection
        offering={offeringSlug}
        rows={accessChangeRows(changes, latestChanges, effective, offeringSlug, today)}
        names={names}
        writable={writable}
        result={query.access}
        welcomeResult={query.welcome}
      />
      <CreditsSection offering={offeringSlug} credits={credits} used={usedCredits} names={names} writable={writable} result={query.credit} />
    </main>
  );
}
