import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PayResult } from "@/lib/referral-payouts";

/** What the button of one reward does with a payout the household check held back (#24). */
const state = vi.hoisted(() => ({ result: {} as unknown, calls: [] as unknown[][], owner: true }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => "owner@example.com" }));
vi.mock("@/lib/admin-auth", () => ({ canAdminSeeEnrollments: () => state.owner }));
vi.mock("@/lib/content-roots", () => ({ customerOfOffering: () => "c" }));
vi.mock("@/lib/enrollment-writer", () => ({ enrollmentsWritable: () => true }));
vi.mock("@/lib/referral-payouts", () => {
  const pay = (name: string) => async (_c: string, session: string, _who: unknown, sent?: number) => (state.calls.push([name, session, sent]), state.result);
  return {
    loadReferralRewards: () => [
      { referredSession: "cs_test_000000000001", offering: "course-a", status: "due" },
      { referredSession: "cs_test_000000000002", offering: "course-b", status: "due" },
    ],
    payRewardAsCashback: pay("cashback"),
    payRewardAsCredit: pay("credit"),
    markRewardPaidManually: pay("manual"),
  };
});

import { payReferralRewardAction } from "@/lib/referral-reward-actions";

const ONE = "cs_test_000000000001";

async function press(how: string, result: PayResult, sent?: string, session = ONE) {
  state.result = result;
  state.calls = [];
  const form = new FormData();
  for (const [k, v] of Object.entries({ offering: "course-a", session, how, ...(sent === undefined ? {} : { sent }) })) form.set(k, v);
  const url = await payReferralRewardAction(form).then(
    () => "",
    (e: Error) => e.message.replace(/^redirect /, "")
  );
  const at = new URL(url, "https://x.example");
  return { path: at.pathname, query: Object.fromEntries(at.searchParams), calls: state.calls };
}

const paid: PayResult = { result: "paid", method: "manual" };

describe("marking one reward paid by hand", () => {
  beforeEach(() => {
    state.owner = true;
  });
  it("a refusal by the household check comes back as not recorded, for that reward", async () => {
    const cases: [PayResult, string][] = [
      [{ result: "same-household" }, "manual-same-household"],
      [{ result: "household-unchecked" }, "manual-unchecked"],
      [{ result: "unavailable", reason: "no address", noAddress: true }, "manual-no-address"],
      [{ result: "amount-changed" }, "manual-amount-changed"],
    ];
    for (const [result, state] of cases) {
      const got = await press("manual", result);
      expect(got.query).toEqual({ paid: state, for: ONE });
      expect(got.calls).toEqual([["manual", ONE, undefined]]);
    }
    expect((await press("manual", { result: "unavailable", reason: "the Stripe key" })).query).toEqual({ paid: "unavailable", why: "the Stripe key" });
  });
  it("cashback and credit keep saying that nothing was paid, and take no confirmation", async () => {
    for (const how of ["cashback", "credit"]) {
      const got = await press(how, { result: "same-household" }, "2000");
      expect(got.query).toEqual({ paid: "same-household" });
      expect(got.calls).toEqual([[how, ONE, undefined]]);
      expect((await press(how, { result: "household-unchecked" })).query).toEqual({ paid: "household-unchecked" });
      expect((await press(how, { result: "unavailable", reason: "no address", noAddress: true })).query).toEqual({ paid: "unavailable", why: "no address" });
    }
  });
  it("passes on the amount the owner confirms; anything but an amount is refused", async () => {
    const got = await press("manual", paid, "2000");
    expect(got.query).toEqual({ paid: "manual" });
    expect(got.calls).toEqual([["manual", ONE, 2000]]);
    for (const sent of ["", "0", "-5", "20.5", "yes"]) {
      const bad = await press("manual", paid, sent);
      expect(bad.query).toEqual({ paid: "error" });
      expect(bad.calls).toEqual([]);
    }
  });
  it("the confirmation needs the same rights: an owner of this course, for its own reward", async () => {
    expect((await press("manual", paid, "2000", "cs_test_000000000002")).query).toEqual({ paid: "not-due" });
    expect(state.calls).toEqual([]);
    state.owner = false;
    const got = await press("manual", paid, "2000");
    expect(got.path).toBe("/admin");
    expect(got.calls).toEqual([]);
  });
});
