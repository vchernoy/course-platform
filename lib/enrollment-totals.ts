import type { EnrollmentReport } from "@/lib/enrollments-report";
import type { HostedHousehold } from "@/lib/household-hosted";
import { moneySumText } from "@/lib/money-text";

/** One number at the top of the Enrollments page. */
export type EnrollmentTotal = readonly [label: string, value: string | number];

/** The numbers at the top of the Enrollments page, in order. Open disputes are listed only when there are some. */
export function enrollmentTotals(
  report: Pick<EnrollmentReport, "counts" | "gross" | "refunds" | "revenue" | "average">,
  hosted: readonly Pick<HostedHousehold, "active" | "members">[]
): EnrollmentTotal[] {
  const hostedMembers = hosted.filter((h) => h.active).reduce((n, h) => n + h.members.length, 0);
  return [
    ["Paid, active", report.counts.active],
    ["Paid, expired", report.counts.expired],
    ["Refunded", report.counts.refunded],
    ...(report.counts.disputed ? [["Payment disputed, access paused", report.counts.disputed] as const] : []),
    ["Added by hand", report.counts.manualActive],
    ["Household members", report.counts.householdMembers + hostedMembers],
    ["Participants (paid + household)", report.counts.participants],
    ["Received (all payments)", moneySumText(report.gross)],
    ["Refunded", moneySumText(report.refunds)],
    ["Revenue (net of refunds)", moneySumText(report.revenue)],
    ["Average payment", moneySumText(report.average)],
  ];
}
