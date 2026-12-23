import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { RewardRow } from "@/lib/referral-rewards";
import type { RewardRules } from "@/lib/referral-settings";

vi.mock("@/lib/referral-reward-actions", () => ({
  payReferralRewardAction: async () => undefined,
  payDueCashbacksAction: async () => undefined,
  payDueCreditsAction: async () => undefined,
}));

import { ReferralRewardsSection, rewardNoticeText } from "@/components/admin/ReferralRewards";

const REF = "user_RRRRRRRRRRRR";
const rules: RewardRules = { holdDays: 14, cashbackDays: 180, referrer: [{ fromMs: 0, amountMinor: 2000 }], referred: [{ fromMs: 0, amountMinor: 2000 }] };

function row(session: string, over: Partial<RewardRow> = {}): RewardRow {
  return {
    referredSession: session,
    offering: "course-a",
    referrer: REF,
    referredPaidAt: "2027-01-01T00:00:00.000Z",
    earnedMinor: 2000,
    offsetMinor: 0,
    amountMinor: 2000,
    currency: "usd",
    status: "due",
    dueAtMs: 0,
    refundedAfterPayout: false,
    ...over,
  };
}

function render(rewards: RewardRow[], noCashback: string[] = [], writable = true, notice: string | null = null) {
  const html = renderToStaticMarkup(
    <ReferralRewardsSection
      offeringSlug="course-a"
      rewards={rewards}
      rewardRules={rules}
      emails={new Map([[REF, "referrer@example.com"]])}
      writable={writable}
      notice={notice}
      currency="usd"
      noCashback={new Set(noCashback)}
    />
  );
  /** One reward's table row (no DOM here: the markup is plain and predictable). */
  const rowHtml = (session: string) => {
    const at = html.indexOf(`data-reward="${session}"`);
    return at < 0 ? "" : html.slice(at, html.indexOf("</tr>", at));
  };
  const buttons = (session: string) => [...rowHtml(session).matchAll(/<button[^>]*data-pay="([a-z]+)"/g)].map((m) => m[1]);
  const text = html.replace(/<[^>]+>/g, "").replace(/&#x27;|&apos;/g, "'");
  return { html, text, rowHtml, buttons };
}

describe("Admin → Referrals → Rewards", () => {
  it("a due reward offers cashback, credit for a later class, and marking it paid by hand", () => {
    const { buttons, text, html } = render([row("cs_test_000000000001")]);
    expect(buttons("cs_test_000000000001")).toEqual(["cashback", "credit", "manual"]);
    expect(text).toContain("Pay as credit for a later class");
    expect(html).not.toContain("data-no-cashback");
    expect(html).toMatch(/name="how" value="credit"\/><button[^>]*data-pay="credit"/);
  });
  it("without a recent platform payment, the credit comes first and is the main button", () => {
    const { buttons, rowHtml } = render([row("cs_test_000000000001"), row("cs_test_000000000002")], ["cs_test_000000000002"]);
    expect(buttons("cs_test_000000000002")).toEqual(["credit", "manual", "cashback"]);
    expect(rowHtml("cs_test_000000000002")).toMatch(/<button[^>]*class="[^"]*bg-zinc-900[^"]*"[^>]*data-pay="credit"/);
    expect(rowHtml("cs_test_000000000002")).toContain("data-no-cashback");
    expect(rowHtml("cs_test_000000000001")).not.toContain("data-no-cashback");
    expect(rowHtml("cs_test_000000000001")).not.toContain("bg-zinc-900");
  });
  it("pays every due reward as cashback or as credit", () => {
    const { text } = render([row("cs_test_000000000001"), row("cs_test_000000000002"), row("cs_test_000000000003", { status: "holding" })]);
    expect(text).toContain("Pay 2 due as cashback");
    expect(text).toContain("Pay 2 due as credit");
  });
  it("shows a reward paid as credit, and no buttons for it", () => {
    const payout = {
      referredSession: "cs_test_000000000001",
      offering: "course-a",
      referrer: REF,
      amount: 2000,
      currency: "usd",
      method: "credit" as const,
      paidAt: "2027-02-01T00:00:00.000Z",
      credit: "credit-abcdefghijkl",
      source: "platform" as const,
    };
    const { buttons, text } = render([row("cs_test_000000000001", { status: "paid", payout })]);
    expect(buttons("cs_test_000000000001")).toEqual([]);
    expect(text).toContain("(credit for a later class, 2027-02-01)");
    expect(text).not.toContain("Pay 1 due");
  });
  it("a reward within one household: no reward, and only the check for a cashback already sent", () => {
    const { buttons, rowHtml, text } = render([row("cs_test_000000000001", { status: "void", sameHousehold: true }), row("cs_test_000000000002", { status: "void" })]);
    expect(rowHtml("cs_test_000000000001")).toContain("No reward: same household");
    expect(buttons("cs_test_000000000001")).toEqual(["check"]);
    expect(rowHtml("cs_test_000000000002")).toContain("Refunded: none");
    expect(text).not.toContain("due as cashback");
  });
  it("one already paid is flagged and stays paid", () => {
    const { buttons, rowHtml } = render([row("cs_test_000000000001", { status: "paid", sameHousehold: true }), row("cs_test_000000000002", { status: "paid" })]);
    expect(rowHtml("cs_test_000000000001")).toContain("data-paid-household");
    expect(rowHtml("cs_test_000000000001")).toContain("stays paid");
    expect(buttons("cs_test_000000000001")).toEqual([]);
    expect(rowHtml("cs_test_000000000002")).not.toContain("data-paid-household");
    // Refunded as well: the refund's own note says what happens, not "stays paid".
    const refunded = render([row("cs_test_000000000001", { status: "paid", sameHousehold: true, refundedAfterPayout: true })]);
    expect(refunded.text).toContain("are in one household.");
    expect(refunded.text).not.toContain("stays paid");
  });
  it("without a writable enrollments source, nothing can be paid", () => {
    const { buttons, text } = render([row("cs_test_000000000001")], ["cs_test_000000000001"], false);
    expect(buttons("cs_test_000000000001")).toEqual([]);
    expect(text).not.toContain("due as credit");
  });
  it("says what happened", () => {
    expect(rewardNoticeText({ paid: "credit" })).toMatch(/^Paid as a credit for a later class/);
    expect(rewardNoticeText({ paid: "batch-credit", n: "2", left: "1" })).toBe("Paid 2 as credit for a later class. 1 couldn't be paid that way: pay them by hand.");
    expect(rewardNoticeText({ paid: "batch", n: "1", left: "2" })).toBe("Paid 1 as cashback. 2 couldn't be paid that way: pay them as credit or by hand.");
    expect(rewardNoticeText({ paid: "same-household" })).toBe("No reward: the referrer and the buyer are in one household. Nothing was paid.");
    expect(rewardNoticeText({ paid: "household-unchecked" })).toMatch(/^Clerk didn't answer.*Nothing was paid\. Try again in a few minutes\.$/);
    expect(rewardNoticeText({ paid: "batch", n: "1", household: "1", unchecked: "2" })).toBe(
      "Paid 1 as cashback. 1 not paid: the referrer and the buyer are in one household, so there is no reward. 2 not paid: Clerk didn't answer, so the household check couldn't run. Try again in a few minutes."
    );
    expect(rewardNoticeText({ paid: "no-lock" })).toContain("credit payouts need Upstash Redis");
    expect(rewardNoticeText({ paid: "unavailable", why: "the referrer has no verified email" })).toBe("Paying rewards isn't available right now: the referrer has no verified email.");
  });
});
