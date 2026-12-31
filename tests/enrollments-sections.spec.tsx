/** The sections of the Enrollments page that decide what to show. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DiscountRow } from "@/lib/discount-rows";
import type { PaidRow } from "@/lib/enrollments-report";

vi.mock("@/lib/access-actions", () => ({ changeAccessAction: async () => undefined }));
vi.mock("@/lib/credit-actions", () => ({ giveCreditAction: async () => undefined }));
vi.mock("@/lib/discount-code-actions", () => ({ createDiscountCodeAction: async () => undefined, stopDiscountCodeAction: async () => undefined }));
vi.mock("@/lib/household-actions", () => ({ decideHouseholdAction: async () => undefined }));

import { CodeLinksSection } from "@/components/admin/enrollments/CodeLinksSection";
import { CreditsSection } from "@/components/admin/enrollments/CreditsSection";
import { DiscountsSection } from "@/components/admin/enrollments/DiscountsSection";
import { DiscountUseSection } from "@/components/admin/enrollments/DiscountUseSection";
import { PaymentsSection } from "@/components/admin/enrollments/PaymentsSection";
import { StudentAccessSection } from "@/components/admin/enrollments/StudentAccessSection";

const names = new Map([["pat@example.com", "Pat Lee"]]);
const text = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("payments", () => {
  const payment: PaidRow = { email: "pat@example.com", paidAt: "2027-03-01T10:00:00.000Z", amount: 48000, currency: "usd", discounts: [], codes: [], status: "active", stripeSession: "cs_test_1", household: { members: [], pending: [], declined: [] } };
  const props = { offering: "course-a", payments: [payment], disputed: 0, repeatBuyers: 0, seats: 1, names, endsRewards: new Map(), latestChanges: new Map() };

  it("says when there are none, without a CSV link", () => {
    expect(text(<PaymentsSection {...props} payments={[]} />)).toBe(" Payments (0) No payments yet. ");
  });
  it("shows the buyer's known name, and the notices only when something needs attention", () => {
    const quiet = text(<PaymentsSection {...props} />);
    expect(quiet).toContain("Download CSV");
    expect(quiet).toContain("pat@example.com Pat Lee");
    expect(quiet).not.toMatch(/disputed|more than once/);
    const loud = text(<PaymentsSection {...props} disputed={1} repeatBuyers={2} />);
    expect(loud).toContain("One payment is disputed");
    expect(loud).toContain("2 buyers have paid for this course more than once");
  });
});

describe("discounts", () => {
  const row = (status: DiscountRow["status"], made = true): DiscountRow => ({
    rule: { id: "d", label: "d", code: "WINTER10", percent: 10, who: { emails: ["pat@example.com"], groups: ["alumni"] }, offerings: "all", exclusive: false },
    uses: 1,
    status,
    ...(made ? { admin: { by: "owner@example.com", createdAt: "2027-02-01T00:00:00.000Z" } } : {}),
  });
  const html = (r: DiscountRow, writable = true) => renderToStaticMarkup(<DiscountsSection offering="course-a" currency="usd" rows={[r]} error={false} names={names} writable={writable} />);
  const canStop = (h: string) => /<button[^>]*>Stop<\/button>/.test(h);

  it("only a discount made in the admin that still works, or will, can be stopped", () => {
    for (const s of ["active", "used up", "not started yet"] as const) expect(canStop(html(row(s))), s).toBe(true);
    for (const s of ["stopped", "ended"] as const) expect(canStop(html(row(s))), s).toBe(false);
    expect(canStop(html(row("active", false)))).toBe(false);
  });
  it("without a place to record changes there is nothing to submit", () => {
    expect(html(row("active"))).toContain("data-discount-form");
    expect(html(row("active"), false)).not.toContain("<form");
  });
  it("lists who can use it", () => {
    expect(html(row("active")).replace(/<[^>]+>/g, "")).toContain("Pat Lee · pat@example.com, group alumni · all courses");
  });
});

describe("student access and credits", () => {
  const props = { offering: "course-a", names, writable: false };
  it("show the result of the last form, and only texts of their own", () => {
    expect(text(<StudentAccessSection {...props} rows={[]} result="done-grant" welcomeResult="sent" />)).toContain("(about 15 minutes). Welcome email sent.");
    expect(text(<StudentAccessSection {...props} rows={[]} result="made up" welcomeResult="sent" />)).not.toMatch(/made up|Welcome email sent/);
    expect(text(<CreditsSection {...props} credits={[]} used={new Set()} result="made up" />)).not.toContain("made up");
  });
  it("have a form only when changes can be recorded", () => {
    for (const writable of [true, false]) {
      expect(renderToStaticMarkup(<StudentAccessSection {...props} writable={writable} rows={[]} />).includes("<form")).toBe(writable);
      expect(renderToStaticMarkup(<CreditsSection {...props} writable={writable} credits={[]} used={new Set()} />).includes("<form")).toBe(writable);
    }
  });
  it("a credit says what it is worth and whether it was used", () => {
    const credit = { id: "credit-abcdefghijkl", email: "pat@example.com", percent: 100, offerings: "all" as const, createdAt: "2027-02-01T00:00:00.000Z", source: "platform" as const };
    const list = (used: string[]) => text(<CreditsSection {...props} credits={[credit]} used={new Set(used)} />);
    expect(list([])).toContain("free seat · any course · given 2027-02-01 · not used yet");
    expect(list([credit.id])).toContain("· used ");
  });
});

it("the discount report and the code links leave no empty section", () => {
  expect(renderToStaticMarkup(<DiscountUseSection discounts={[]} />)).toBe("");
  expect(renderToStaticMarkup(<CodeLinksSection offering="course-a" rows={[]} counted />)).toBe("");
});
