import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnrollmentRecord } from "@/lib/enrollment-records";
import type { HouseholdEvent } from "@/lib/household";
import { referrerForPurchase } from "@/lib/referral-profile";

// Use the real settings parser, mayShare policy and referral decision. The only
// approved promoter has no enrollment, so the selected email determines credit.
const getUser = vi.hoisted(() => vi.fn());
vi.mock("@clerk/nextjs/server", () => ({ clerkClient: async () => ({ users: { getUser } }) }));
vi.mock("@/lib/content-roots", () => ({
  customerConfigFiles: () => ["referrals.yaml"],
  readContentFile: () => "share: approved\npromoters: [promoter@example.com]",
}));
// The households and payments of each customer.
const store = vi.hoisted(() => ({ records: {} as Record<string, unknown[]>, events: (_customer: string): unknown[] => [] }));
vi.mock("@/lib/enrollment-records", () => ({
  loadAllEnrollmentRecords: (customer: string) => store.records[customer] ?? [],
  loadHouseholdEvents: (customer: string) => store.events(customer),
}));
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

describe("referrerForPurchase: a referral within one household isn't credited", () => {
  const S = "cs_test_000000000001";
  const payment: EnrollmentRecord = { email: "promoter@example.com", userId: touch.referrer, offering: "other-course", paidAt: "2026-12-01T00:00:00.000Z", stripeSession: S, source: "stripe" };
  const event = (over: Partial<HouseholdEvent> = {}): HouseholdEvent => ({
    stripeSession: S,
    offering: "other-course",
    kind: "approve",
    email: "buyer@example.com",
    relation: "spouse",
    at: "2026-12-02T00:00:00.000Z",
    by: "owner@example.com",
    ...over,
  });
  const only = (customer: string, ...events: HouseholdEvent[]) => (c: string) => (c === customer ? events : []);
  const credit = (b: Partial<Parameters<typeof referrerForPurchase>[2]> = {}) => referrerForPurchase("customer", "course", { ...buyer, ...b }, (touch.at + 60) * 1000);
  beforeEach(() => {
    getUser.mockReset().mockResolvedValue({ id: touch.referrer, primaryEmailAddress: promoter, emailAddresses: [promoter, other] });
    store.records = { customer: [payment], "other-customer": [payment] };
    store.events = () => [];
  });

  it("the payer refers their household member", async () => {
    expect(await credit()).toBe(touch.referrer);
    store.events = only("customer", event());
    expect(await credit()).toBeNull();
  });
  it("the member refers the payer", async () => {
    store.records = { customer: [{ ...payment, email: "buyer@example.com", userId: buyer.userId }] };
    store.events = only("customer", event({ email: "promoter@example.com" }));
    expect(await credit()).toBeNull();
  });
  it("one member refers another", async () => {
    store.records = { customer: [{ ...payment, email: "payer@example.com", userId: "user_PPPPPPPPPPPP" }] };
    store.events = only("customer", event(), event({ email: "promoter@example.com" }));
    expect(await credit()).toBeNull();
  });
  it("a second verified address of either person is found", async () => {
    store.events = only("customer", event({ email: "buyer2@example.com" }));
    expect(await credit({ otherEmails: ["buyer2@example.com"] })).toBeNull();
    store.records = { customer: [{ ...payment, email: "buyer@example.com", userId: buyer.userId }] };
    store.events = only("customer", event({ email: "other@example.com" }));
    expect(await credit()).toBeNull();
  });
  it("a removed member still counts; a pending or declined request doesn't", async () => {
    store.events = only("customer", event(), event({ kind: "remove" }));
    expect(await credit()).toBeNull();
    store.events = only("customer", event({ kind: "request", by: "payer" }));
    expect(await credit()).toBe(touch.referrer);
    store.events = only("customer", event({ kind: "request", by: "payer" }), event({ kind: "decline" }));
    expect(await credit()).toBe(touch.referrer);
  });
  it("another customer's household doesn't count", async () => {
    store.events = only("other-customer", event());
    expect(await credit()).toBe(touch.referrer);
  });
  it("household files that can't be read change nothing: the payout checks again", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    store.events = () => {
      throw new Error("unreadable");
    };
    expect(await credit()).toBe(touch.referrer);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});
