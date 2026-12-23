import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnrollmentRecord } from "@/lib/enrollment-records";
import type { ReferralPayout } from "@/lib/referral-rewards";

/** What Clerk says about the two people decides a payout, by verified addresses only (#24). */
const getUser = vi.hoisted(() => vi.fn());
vi.mock("@clerk/nextjs/server", () => ({ clerkClient: async () => ({ users: { getUser } }) }));

import { markRewardPaidManually } from "@/lib/referral-payouts";
import { referralRewards } from "@/lib/referral-rewards";
import { rewardsFor, validateReferralSettings } from "@/lib/referral-settings";

const REF = "user_RRRRRRRRRRRR";
const BUYER = "user_BBBBBBBBBBBB";
const T0 = Date.parse("2027-01-20T12:00:00Z");
const settings = validateReferralSettings({ rewards: { holdDays: 14, referrer: [{ from: "2026-12-01", amount: 20 }] } });
const rec = (stripeSession: string, email: string, userId: string, referredBy?: string): EnrollmentRecord => ({
  email,
  userId,
  offering: "course-a",
  paidAt: new Date(T0 - 20 * 86_400_000).toISOString(),
  amount: 40000,
  currency: "usd",
  stripeSession,
  source: "stripe",
  ...(referredBy ? { referredBy } : {}),
});
const records = [rec("cs_test_000000000001", "referrer@example.com", REF), rec("cs_test_000000000002", "buyer@example.com", BUYER, REF)];
const addr = (emailAddress: string, status = "verified") => ({ emailAddress, verification: { status } });
const user = (...emails: ReturnType<typeof addr>[]) => ({ primaryEmailAddress: emails[0], emailAddresses: emails });

async function pay(accounts: Record<string, unknown>, sentMinor?: number) {
  getUser.mockReset().mockImplementation(async (id: string) => {
    const a = accounts[id];
    if (a instanceof Error) throw a;
    return a;
  });
  const written: ReferralPayout[] = [];
  const result = await markRewardPaidManually("c", "cs_test_000000000002", {
    stripe: null,
    lock: null,
    nowMs: T0,
    settings,
    records,
    rewards: referralRewards(records, new Map(), (o) => rewardsFor(settings, o), T0),
    households: [new Set(["referrer@example.com", "second@example.com"])],
    readCredit: async () => null,
    recorded: async () => false,
    write: async (_c, p) => (written.push(p), "created"),
  }, sentMinor);
  return { result, written };
}

describe("the household check before a payout, from Clerk", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  it("finds the buyer's second verified address; an unverified one doesn't count", async () => {
    const found = await pay({ [REF]: user(addr("referrer@example.com")), [BUYER]: user(addr("buyer@example.com"), addr("second@example.com")) });
    expect(found).toEqual({ result: { result: "same-household" }, written: [] });
    const unverified = await pay({ [REF]: user(addr("referrer@example.com")), [BUYER]: user(addr("buyer@example.com"), addr("second@example.com", "unverified")) });
    expect(unverified.result).toEqual({ result: "paid", method: "manual" });
  });
  it("either account not read: nothing is recorded", async () => {
    for (const id of [REF, BUYER]) {
      const ok = { [REF]: user(addr("referrer@example.com")), [BUYER]: user(addr("buyer@example.com")) };
      const got = await pay({ ...ok, [id]: Object.assign(new Error("unavailable"), { status: 503 }) });
      expect(got).toEqual({ result: { result: "household-unchecked" }, written: [] });
      // Sent already, and the owner says so: recorded, marked as unchecked.
      const sent = await pay({ ...ok, [id]: Object.assign(new Error("unavailable"), { status: 503 }) }, 2000);
      expect(sent.result).toEqual({ result: "paid", method: "manual" });
      expect(sent.written).toMatchObject([{ method: "manual", amount: 2000, household: "unchecked" }]);
    }
  });
  it("a deleted account is an answer: the addresses on its payments are compared", async () => {
    const gone = Object.assign(new Error("not found"), { status: 404 });
    expect((await pay({ [REF]: gone, [BUYER]: user(addr("buyer@example.com")) })).result).toEqual({ result: "paid", method: "manual" });
    expect((await pay({ [REF]: gone, [BUYER]: user(addr("second@example.com")) })).result).toEqual({ result: "same-household" });
  });
});
