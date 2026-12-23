/**
 * Referrals inside one household earn no reward (#24), pure (no file, Clerk or Stripe access).
 *
 * A household here is the payer or host plus everyone an owner ever approved for them, in any course
 * of one customer; two approved members of the same payer are one household too. It is built from the
 * `approve` events (lib/household.ts), not from today's members: someone removed later still counts,
 * and a request that is pending or was declined never does: only an owner's approval makes a
 * household. Deleting a mistaken event file undoes it.
 *
 * Checked at checkout (lib/referral-profile.ts), in the lists of rewards, by the emails on payment
 * records (lib/referral-rewards.ts), and before every payout, also by the verified addresses in Clerk
 * (lib/referral-payouts.ts).
 */
import type { EnrollmentRecord } from "@/lib/enrollment-records";
import type { HouseholdEvent } from "@/lib/household";
import { canonicalEmailForReferral } from "@/lib/referrals";
import type { RewardRow } from "@/lib/referral-rewards";

/** The addresses of one household, as canonicalEmailForReferral spells them. */
export type HouseholdEmails = ReadonlySet<string>;

type Payment = Pick<EnrollmentRecord, "stripeSession" | "offering" | "email" | "userId">;

/**
 * The households of one customer, from its events and all its payments (refunded ones too: a refund
 * ends the access, not the household).
 */
export function referralHouseholds(events: readonly HouseholdEvent[], payments: readonly Payment[]): HouseholdEmails[] {
  const paymentOf = new Map(payments.map((p) => [p.stripeSession, p]));
  // One household per payer or host, over all their payments and courses.
  const byHost = new Map<string, Set<string>>();
  for (const e of events) {
    if (e.kind !== "approve") continue;
    const payment = paymentOf.get(e.stripeSession);
    // An event for another course than its payment grants nothing (lib/enrollment-records.ts), nor does it count here.
    if (payment && payment.offering !== e.offering) continue;
    const host = e.host ?? payment?.email;
    // Without its payment record the payer is unknown; the members are still one household.
    const key = host ? canonicalEmailForReferral(host) : e.stripeSession;
    let emails = byHost.get(key);
    if (!emails) byHost.set(key, (emails = new Set(host ? [key] : [])));
    emails.add(canonicalEmailForReferral(e.email));
  }
  return [...byHost.values()];
}

/** Whether one household has an address of each of these two people. */
export function sameHousehold(emailsA: readonly string[], emailsB: readonly string[], households: readonly HouseholdEmails[]): boolean {
  const [a, b] = [emailsA, emailsB].map((list) => list.map(canonicalEmailForReferral)) as [string[], string[]];
  return households.some((h) => a.some((e) => h.has(e)) && b.some((e) => h.has(e)));
}

/** The addresses an account paid with (each was its verified address at that checkout). */
export function paymentEmails(payments: readonly Payment[], userId: string | undefined): string[] {
  return userId ? [...new Set(payments.filter((p) => p.userId === userId).map((p) => p.email))] : [];
}

/** The buyer's addresses known from payment records: this payment's, and their account's other payments. */
export function buyerPaymentEmails(payments: readonly Payment[], purchase: Payment): string[] {
  return [...new Set([purchase.email, ...paymentEmails(payments, purchase.userId)])];
}

/** For the lists of rewards: whether a referred purchase was made within one household, by the emails on payment records. */
export function householdPurchaseCheck(payments: readonly Payment[], households: readonly HouseholdEmails[]): (purchase: Payment & { referredBy?: string }) => boolean {
  if (!households.length) return () => false;
  return (r) => Boolean(r.referredBy) && sameHousehold(paymentEmails(payments, r.referredBy), buyerPaymentEmails(payments, r), households);
}

/** An unpaid reward that approving a household request would end, with the two people's addresses. */
export type EndedReward = { referrer: string; buyer: string; offering: string; earnedMinor: number; currency: string };

/**
 * The unpaid rewards (in hold or due) that end when an owner approves this pending request: those
 * within the household as it would be then. `rewards` are the customer's, worked out from the same
 * events, so one already within a household isn't among the unpaid.
 */
export function rewardsEndedByApproval(input: {
  events: readonly HouseholdEvent[];
  payments: readonly Payment[];
  rewards: readonly RewardRow[];
  request: { stripeSession: string; offering: string; email: string };
}): EndedReward[] {
  const { events, payments, rewards, request } = input;
  const unpaid = rewards.filter((r) => r.status === "due" || r.status === "holding");
  if (!unpaid.length) return [];
  const approval: HouseholdEvent = { ...request, kind: "approve", relation: "other", at: "", by: "" };
  const after = referralHouseholds([...events, approval], payments);
  const paymentOf = new Map(payments.map((p) => [p.stripeSession, p]));
  return unpaid.flatMap((r) => {
    const purchase = paymentOf.get(r.referredSession);
    if (!purchase) return [];
    const referrerEmails = paymentEmails(payments, r.referrer);
    const buyerEmails = buyerPaymentEmails(payments, purchase);
    for (const h of after) {
      const inHousehold = (e: string) => h.has(canonicalEmailForReferral(e));
      const referrer = referrerEmails.find(inHousehold);
      const buyer = buyerEmails.find(inHousehold);
      if (referrer && buyer) return [{ referrer, buyer, offering: r.offering, earnedMinor: r.earnedMinor, currency: r.currency }];
    }
    return [];
  });
}
