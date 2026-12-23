import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PayResult } from "@/lib/referral-payouts";
import type { RewardRow } from "@/lib/referral-rewards";

/** Paying every due reward at once, with the household rule (#24). */
const state = vi.hoisted(() => ({ rows: [] as unknown[], results: {} as Record<string, unknown>, tried: [] as string[] }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => "owner@example.com" }));
vi.mock("@/lib/admin-auth", () => ({ canAdminSeeEnrollments: () => true }));
vi.mock("@/lib/content-roots", () => ({ customerOfOffering: () => "c" }));
vi.mock("@/lib/enrollment-writer", () => ({ enrollmentsWritable: () => true }));
vi.mock("@/lib/referral-payouts", () => {
  const pay = async (_c: string, session: string) => (state.tried.push(session), state.results[session]);
  return { loadReferralRewards: () => state.rows, payRewardAsCashback: pay, payRewardAsCredit: pay, markRewardPaidManually: pay };
});

import { payDueCashbacksAction, payDueCreditsAction } from "@/lib/referral-reward-actions";

const row = (referredSession: string, over: Partial<RewardRow> = {}) => ({ referredSession, offering: "course-a", status: "due", ...over });

async function run(action: (f: FormData) => Promise<void>): Promise<Record<string, string>> {
  const form = new FormData();
  form.set("offering", "course-a");
  const url = await action(form).then(
    () => "",
    (e: Error) => e.message.replace(/^redirect /, "")
  );
  return Object.fromEntries(new URL(url, "https://x.example").searchParams);
}

describe("paying all due rewards", () => {
  beforeEach(() => {
    state.tried = [];
  });
  it.each([
    ["batch", payDueCashbacksAction],
    ["batch-credit", payDueCreditsAction],
  ])("%s counts apart what the household rule held back, and still tries ended rewards for a payout already sent", async (paid, action) => {
    state.rows = [
      row("one"),
      row("two"),
      row("three"),
      row("ended", { status: "void", sameHousehold: true }),
      row("refunded", { status: "void" }),
      row("holding", { status: "holding" }),
      row("paid", { status: "paid", sameHousehold: true }),
      row("elsewhere", { offering: "course-b" }),
    ];
    state.results = {
      one: { result: "paid", method: "cashback" },
      two: { result: "same-household" },
      three: { result: "household-unchecked" },
      ended: { result: "same-household" },
    } satisfies Record<string, PayResult>;
    expect(await run(action)).toEqual({ paid, n: "1", left: "0", failed: "0", household: "1", unchecked: "1" });
    expect(state.tried).toEqual(["one", "two", "three", "ended"]);
  });
  it("says the household check couldn't run, not that Redis is missing, when both happen", async () => {
    state.rows = [row("one"), row("two")];
    state.results = { one: { result: "no-lock" }, two: { result: "household-unchecked" } } satisfies Record<string, PayResult>;
    expect(await run(payDueCashbacksAction)).toEqual({ paid: "batch", n: "0", left: "0", failed: "0", nolock: "1", unchecked: "1" });
  });
});
