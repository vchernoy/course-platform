import { describe, expect, it, vi } from "vitest";
import type { EnrollmentRecord } from "@/lib/enrollment-records";
import type { Credit } from "@/lib/credits";
import type { ReferralPayout } from "@/lib/referral-rewards";

/** A reward credit goes only to an address the referrer has verified (lib/verified-email.ts). */
const state = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@clerk/nextjs/server", () => ({ clerkClient: async () => ({ users: { getUser: async () => state.user } }) }));

import { payRewardAsCredit } from "@/lib/referral-payouts";
import { referralRewards } from "@/lib/referral-rewards";
import { rewardsFor, validateReferralSettings } from "@/lib/referral-settings";

const REF = "user_RRRRRRRRRRRR";
const T0 = Date.parse("2027-01-20T12:00:00Z");
const settings = validateReferralSettings({ rewards: { holdDays: 14, referrer: [{ from: "2026-12-01", amount: 20 }] } });
const referred: EnrollmentRecord = {
  email: "buyer@example.com",
  userId: "user_BBBBBBBBBBBB",
  offering: "course-a",
  paidAt: new Date(T0 - 20 * 86_400_000).toISOString(),
  amount: 40000,
  currency: "usd",
  stripeSession: "cs_test_000000000001",
  source: "stripe",
  referredBy: REF,
};
const stripe = {
  checkout: {
    sessions: {
      retrieve: async (id: string) => ({
        id,
        payment_intent: "pi_REFERRED0001",
        metadata: { source: "course-platform", customer: "c", offering: "course-a", user_id: referred.userId, email: referred.email, referred_by: REF },
      }),
    },
  },
  paymentIntents: { retrieve: async (pi: string) => ({ id: pi, latest_charge: { amount: 40000, amount_refunded: 0, refunded: false, paid: true, disputed: false, currency: "usd" } }) },
  refunds: { list: () => ({ autoPagingToArray: async () => [] }) },
};

async function pay() {
  const credits: Credit[] = [];
  const written: ReferralPayout[] = [];
  const records = [referred];
  const result = await payRewardAsCredit("c", referred.stripeSession, "owner@example.com", {
    stripe: stripe as never,
    nowMs: T0,
    settings,
    records,
    rewards: referralRewards(records, new Map(), (o) => rewardsFor(settings, o), T0),
    write: async (_c, p) => (written.push(p), "created"),
    recorded: async () => false,
    lock: async (_k, fn) => fn(),
    readCredit: async () => null,
    writeCredit: async (_c, c) => (credits.push(c), "created"),
    creditOfferings: () => "all",
  });
  return { result, credits, written };
}

const addr = (emailAddress: string, status: string) => ({ emailAddress, verification: { status } });

describe("the reward credit's email", () => {
  it("is not an unverified primary address: none verified, nothing is given", async () => {
    const primary = addr("unverified@example.com", "unverified");
    state.user = { id: REF, primaryEmailAddress: primary, emailAddresses: [primary] };
    const { result, credits, written } = await pay();
    expect(result).toEqual({ result: "unavailable", reason: "the referrer has no verified email" });
    expect(credits).toEqual([]);
    expect(written).toEqual([]);
  });
  it("is another verified address when the primary isn't verified", async () => {
    const primary = addr("unverified@example.com", "unverified");
    state.user = { id: REF, primaryEmailAddress: primary, emailAddresses: [primary, addr("Verified@Example.com", "verified")] };
    const { result, credits } = await pay();
    expect(result).toEqual({ result: "paid", method: "credit" });
    expect(credits[0]!.email).toBe("verified@example.com");
  });
  it("is the verified primary address", async () => {
    const primary = addr("referrer@example.com", "verified");
    state.user = { id: REF, primaryEmailAddress: primary, emailAddresses: [primary, addr("other@example.com", "verified")] };
    const { credits } = await pay();
    expect(credits[0]!.email).toBe("referrer@example.com");
  });
});
