import { describe, expect, it, vi } from "vitest";
import { referrerForPurchase } from "@/lib/referral-profile";

// Use the real settings parser, mayShare policy and referral decision. The only
// approved promoter has no enrollment, so the selected email determines credit.
const getUser = vi.hoisted(() => vi.fn());
vi.mock("@clerk/nextjs/server", () => ({ clerkClient: async () => ({ users: { getUser } }) }));
vi.mock("@/lib/content-roots", () => ({
  customerConfigFiles: () => ["referrals.yaml"],
  readContentFile: () => "share: approved\npromoters: [promoter@example.com]",
}));
vi.mock("@/lib/enrollment-records", () => ({ loadAllEnrollmentRecords: () => [] }));
vi.mock("@/lib/students", () => ({
  normalizeEmail: (email: string) => email.trim().toLowerCase(),
  loadManualStudentsForCustomer: () => ({ students: [] }),
}));

const touch = { referrer: "user_RRRRRRRRRRRR", at: 1800000000 };
const buyer = {
  userId: "user_BBBBBBBBBBBB",
  email: "buyer@example.com",
  createdAtMs: null,
  referrals: { course: { first: touch, last: touch } },
};
const address = (name: string, status: string) => ({ emailAddress: name + "@example.com", verification: { status } });
const promoter = address("promoter", "verified");
const other = address("other", "verified");

describe("referrerForPurchase checks the verified address against approved promoters", () => {
  it.each([
    { scenario: "uses the verified primary even if listed last", primary: promoter, secondary: other, credit: touch.referrer },
    { scenario: "uses a verified fallback", primary: address("other", "unverified"), secondary: promoter, credit: touch.referrer },
    { scenario: "declines an unapproved verified primary", primary: other, secondary: promoter, credit: null },
    { scenario: "declines an unverified promoter with no verified email", primary: address("promoter", "unverified"), secondary: address("other", "unverified"), credit: null },
  ])("$scenario", async ({ primary, secondary, credit }) => {
    getUser.mockReset().mockResolvedValue({
      id: touch.referrer,
      primaryEmailAddress: primary,
      emailAddresses: primary.verification.status === "verified" ? [secondary, primary] : [primary, secondary],
    });
    const result = await referrerForPurchase("customer", "course", buyer, (touch.at + 60) * 1000);
    expect(getUser).toHaveBeenCalledWith(touch.referrer);
    expect(result).toBe(credit);
  });
});
