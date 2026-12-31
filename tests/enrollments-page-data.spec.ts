/** What the Enrollments page loads and shows even when a part of it can't be read. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PaidRow } from "@/lib/enrollments-report";

const calls = vi.hoisted(() => ({ store: vi.fn((): object | null => null), stats: vi.fn(), discounts: vi.fn(), rewards: vi.fn(), ended: vi.fn() }));

vi.mock("@/lib/admin-auth", () => ({ canAdminSeeEnrollments: (_admin: string, offering: string) => offering === "course-a" }));
vi.mock("@/lib/referral-stats", () => ({ statsStore: calls.store }));
vi.mock("@/lib/code-link-stats", async (orig) => ({ ...(await orig<typeof import("@/lib/code-link-stats")>()), readCodeStats: calls.stats }));
vi.mock("@/lib/discount-live-uses", () => ({ liveUses: async () => ({ paid: new Map(), back: new Set() }) }));
vi.mock("@/lib/discounts-load", () => ({ loadDiscountsForCustomer: calls.discounts, discountUses: () => ({ usesById: new Map([["past", 2]]) }) }));
vi.mock("@/lib/enrollment-records", () => ({ loadHouseholdEvents: () => [] }));
vi.mock("@/lib/referral-payouts", () => ({ loadReferralRewards: calls.rewards }));
vi.mock("@/lib/referral-household", () => ({ rewardsEndedByApproval: calls.ended }));

import { loadCodeLinkRows } from "@/lib/code-link-rows-load";
import { loadDiscountRows } from "@/lib/discount-rows-load";
import { rewardsEndedByRequests } from "@/lib/household-ended-rewards";

let lines: string[];
beforeEach(() => {
  lines = [];
  vi.spyOn(console, "error").mockImplementation((line: string) => void lines.push(line));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

const payments = [{ offering: "course-a", codes: ["WINTER10"] }];
const paidOnly = { code: "WINTER10", opens: 0, people: 0, signedIn: 0, sources: {}, paid: 1 };

it("code links: without Redis only paid uses, and the page says that opens aren't counted", async () => {
  expect(await loadCodeLinkRows("course-a", payments)).toEqual({ rows: [paidOnly], counted: false });
  expect(calls.stats).not.toHaveBeenCalled();
});

it("code links: opens from Redis; when it fails, paid uses are still there", async () => {
  calls.store.mockReturnValue({});
  calls.stats.mockResolvedValueOnce([{ code: "WINTER10", opens: 7, people: 5, signedIn: 2, sources: {} }]);
  expect(await loadCodeLinkRows("course-a", payments)).toEqual({ rows: [{ ...paidOnly, opens: 7, people: 5, signedIn: 2 }], counted: true });
  expect(lines).toEqual([]);
  calls.stats.mockRejectedValueOnce(new Error("down"));
  expect(await loadCodeLinkRows("course-a", payments)).toEqual({ rows: [paidOnly], counted: true });
  expect(lines).toEqual([expect.stringMatching(/^\[code-links\] course-a: /)]);
});

it("discounts: with their uses; an unreadable file gives no rows and says so", async () => {
  const rule = { id: "past", label: "past", who: { everyone: true }, offerings: "all", exclusive: false };
  calls.discounts.mockReturnValueOnce({ config: { discounts: [rule] }, adminCodes: [] });
  expect(await loadDiscountRows("acme", "course-a")).toEqual({ rows: [{ rule, uses: 2, status: "active" }], error: false });
  calls.discounts.mockImplementationOnce(() => {
    throw new Error("discounts.yaml: bad");
  });
  expect(await loadDiscountRows("acme", "course-a")).toEqual({ rows: [], error: true });
  expect(lines).toEqual([expect.stringMatching(/^\[discounts\] course-a: /)]);
});

const paid = (status: PaidRow["status"], pending: string[]) => ({ stripeSession: "cs_test_1", status, household: { members: [], declined: [], pending: pending.map((email) => ({ email })) } }) as unknown as PaidRow;
const ended = (paidRows: PaidRow[]) => rewardsEndedByRequests("acme", "course-a", "owner@example.com", paidRows, []);

it("rewards a request would end: not looked up when no payment that counts has a request", () => {
  expect(ended([paid("active", []), paid("refunded", ["kim@example.com"]), paid("disputed", ["kim@example.com"])]).size).toBe(0);
  expect(calls.rewards).not.toHaveBeenCalled();
});

it("rewards a request would end: without details for a course this admin can't see; none when they can't be read", () => {
  const here = { offering: "course-a", earnedMinor: 2000 };
  calls.ended.mockReturnValueOnce([here, { offering: "course-b", earnedMinor: 9900 }]).mockReturnValueOnce([]);
  expect(ended([paid("active", ["kim@example.com", "lee@example.com"])])).toEqual(new Map([["cs_test_1", new Map([["kim@example.com", [here, null]]])]]));
  calls.rewards.mockImplementationOnce(() => {
    throw new Error("referrals.yaml: bad");
  });
  expect(ended([paid("active", ["kim@example.com"])]).size).toBe(0);
  expect(lines).toEqual([expect.stringMatching(/^\[referral-rewards\] course-a: /)]);
});
