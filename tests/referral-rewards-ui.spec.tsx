import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { RewardRow } from "@/lib/referral-rewards";
import type { RewardRules } from "@/lib/referral-settings";

vi.mock("@/lib/referral-reward-actions", () => ({
  payReferralRewardAction: async () => undefined,
  payDueCashbacksAction: async () => undefined,
  payDueCreditsAction: async () => undefined,
}));

import { ReferralRewardsSection, rewardNoticeText, rewardToConfirm } from "@/components/admin/ReferralRewards";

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

function render(rewards: RewardRow[], noCashback: string[] = [], writable = true, notice: string | null = null, byHand: Record<string, number> = {}, toConfirm: string | null = null) {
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
      byHand={new Map(Object.entries(byHand))}
      toConfirm={toConfirm}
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
  it("a mark by hand that was refused asks whether that reward was already sent, with its amount", () => {
    const one = "cs_test_000000000001";
    const rewards = [row(one, { amountMinor: 1500 }), row("cs_test_000000000002")];
    const amounts = { [one]: 1500, cs_test_000000000002: 2000 };
    const { html, text } = render(rewards, [], true, null, amounts, one);
    expect(html.match(/data-already-sent/g)).toHaveLength(1);
    expect(html).toMatch(/name="session" value="cs_test_000000000001"\/><input[^>]*name="how" value="manual"\/><input[^>]*name="sent" value="1500"\/><button[^>]*data-already-sent="cs_test_000000000001"/);
    expect(text).toContain("I already sent $15, record it");
    expect(text).toContain("referrer@example.com, for the payment of 2027-01-01");
    // Not without being refused, for a reward that can't be recorded (or isn't here), or without write access.
    expect(render(rewards, [], true, null, amounts).html).not.toContain("data-already-sent");
    expect(render(rewards, [], true, null, {}, one).html).not.toContain("data-already-sent");
    expect(render(rewards, [], true, null, amounts, "cs_test_000000000009").html).not.toContain("data-already-sent");
    expect(render(rewards, [], false, null, amounts, one).html).not.toContain("data-already-sent");
  });
  it("a reward that ended as same household can still be recorded as sent by hand, when there was one to send", () => {
    const ended = row("cs_test_000000000001", { status: "void", sameHousehold: true });
    const { buttons, rowHtml } = render([ended], [], true, null, { cs_test_000000000001: 2000 });
    expect(rowHtml("cs_test_000000000001")).toContain("Already sent by hand?");
    expect(rowHtml("cs_test_000000000001")).toContain('data-already-sent="cs_test_000000000001"');
    expect(buttons("cs_test_000000000001")).toEqual(["check"]);
    expect(render([ended]).html).not.toContain("data-already-sent");
    expect(render([ended], [], false, null, { cs_test_000000000001: 2000 }).html).not.toContain("data-already-sent");
  });
  it("shows how a reward confirmed as sent was recorded", () => {
    const payout = { referredSession: "cs_test_000000000001", offering: "course-a", referrer: REF, amount: 2000, currency: "usd", method: "manual" as const, paidAt: "2027-02-01T00:00:00.000Z", source: "platform" as const };
    const paid = (household?: "same" | "unchecked") => render([row("cs_test_000000000001", { status: "paid", payout: { ...payout, ...(household ? { household } : {}) } })]).html;
    expect(paid("same")).toContain("data-paid-household");
    expect(paid("unchecked")).toContain("data-household-unchecked");
    expect(paid()).not.toMatch(/data-paid-household|data-household-unchecked/);
  });
  it("tells the owner to check first, then send, then mark", () => {
    const { text } = render([row("cs_test_000000000001")]);
    expect(text).toMatch(/Paying by hand: first check .* then send the\s+money, then mark it paid/);
    expect(text).not.toContain("pay by hand and mark it paid");
    expect(rewardNoticeText({ paid: "no-lock" })).toContain("check the reward first, then send the money, then mark it paid");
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
    for (const paid of ["manual-same-household", "manual-unchecked", "manual-no-address", "manual-amount-changed"]) {
      expect(rewardNoticeText({ paid, for: "cs_test_000000000001" })).toMatch(/^Not recorded: /);
      expect(rewardNoticeText({ paid })).not.toContain("Nothing was paid");
      expect(rewardToConfirm({ paid, for: "cs_test_000000000001" })).toBe("cs_test_000000000001");
    }
    expect(rewardToConfirm({ paid: "same-household", for: "cs_test_000000000001" })).toBeNull();
    expect(rewardToConfirm({ paid: "manual", for: "cs_test_000000000001" })).toBeNull();
    expect(rewardNoticeText({ paid: "unavailable", why: "the referrer has no verified email" })).toBe("Paying rewards isn't available right now: the referrer has no verified email.");
  });
});
