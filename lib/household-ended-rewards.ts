import type { EndedRewardNote } from "@/components/admin/AdminHousehold";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { loadHouseholdEvents, type LoadedEnrollmentRecord } from "@/lib/enrollment-records";
import type { PaidRow } from "@/lib/enrollments-report";
import { logErrorText } from "@/lib/log-error";
import { rewardsEndedByApproval } from "@/lib/referral-household";
import { loadReferralRewards } from "@/lib/referral-payouts";

/**
 * Per payment with a pending household request, and per requested email: the unpaid referral rewards
 * approving it would end (#24). A reward for a course whose payments this admin may not see is
 * mentioned without its details. Empty when the referral settings can't be read.
 */
export function rewardsEndedByRequests(
  customer: string,
  offering: string,
  admin: string | undefined,
  paid: readonly PaidRow[],
  payments: readonly LoadedEnrollmentRecord[]
): Map<string, Map<string, EndedRewardNote[]>> {
  const out = new Map<string, Map<string, EndedRewardNote[]>>();
  const asked = paid.filter((r) => r.status !== "refunded" && r.status !== "disputed" && r.household.pending.length);
  if (!asked.length) return out;
  try {
    const rewards = loadReferralRewards(customer);
    const events = loadHouseholdEvents(customer);
    for (const r of asked) {
      const byEmail = new Map<string, EndedRewardNote[]>();
      for (const p of r.household.pending) {
        const ended = rewardsEndedByApproval({ events, payments, rewards, request: { stripeSession: r.stripeSession, offering, email: p.email } });
        if (ended.length) byEmail.set(p.email, ended.map((e) => (canAdminSeeEnrollments(admin, e.offering) ? e : null)));
      }
      if (byEmail.size) out.set(r.stripeSession, byEmail);
    }
  } catch (e) {
    console.error(`[referral-rewards] ${offering}: ${logErrorText(e)}`);
  }
  return out;
}
