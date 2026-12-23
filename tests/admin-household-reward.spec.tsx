import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PaidRow } from "@/lib/enrollments-report";

vi.mock("@/lib/household-actions", () => ({ decideHouseholdAction: async () => undefined }));

import { AdminHousehold, type EndedRewardNote } from "@/components/admin/AdminHousehold";

const request = { email: "member@example.com", relation: "spouse" as const, requestedAt: "2027-01-02T00:00:00.000Z" };
const row = (status: PaidRow["status"] = "active") =>
  ({ email: "payer@example.com", stripeSession: "cs_test_000000000001", status, household: { members: [], pending: [request], declined: [] } }) as unknown as PaidRow;
const ended: EndedRewardNote = { referrer: "payer@example.com", buyer: "member@example.com", offering: "course-b", earnedMinor: 2000, currency: "usd" };

function text(notes?: EndedRewardNote[], status?: PaidRow["status"]) {
  const html = renderToStaticMarkup(<AdminHousehold offering="course-a" row={row(status)} seats={1} endsRewards={notes && new Map([[request.email, notes]])} />);
  return html.replace(/<[^>]+>/g, "");
}

describe("a pending household request that ends a referral reward (#24)", () => {
  it("says who referred whom and what approving ends", () => {
    expect(text([ended])).toContain("payer@example.com referred member@example.com; approving ends a $20 reward.");
  });
  it("without details for a course this admin can't see the payments of", () => {
    const t = text([null]);
    expect(t).toContain("One person in this household referred another for another course; approving ends that reward.");
    expect(t).not.toMatch(/\$\d|payer@example\.com|course-b/);
  });
  it("says nothing when no unpaid reward ends, or the payment is refunded", () => {
    expect(text()).not.toContain("reward");
    expect(text([])).not.toContain("reward");
    expect(text([ended], "refunded")).not.toContain("reward");
  });
});
