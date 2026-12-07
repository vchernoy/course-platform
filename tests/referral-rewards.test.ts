import assert from "node:assert/strict";
import { describe, it } from "node:test";
import yaml from "yaml";
import { quote, validateDiscountsContent } from "../lib/discounts";
import type { EnrollmentRecord, RefundRecord } from "../lib/enrollment-records";
import { markRewardPaidManually, payRewardAsCashback, REWARD_REFUND_KIND } from "../lib/referral-payouts";
import { referralDiscountRule } from "../lib/referral-profile";
import {
  cashbackCandidates,
  courseStartMs,
  cashbackRoom,
  rateAt,
  referralPayoutPath,
  referralRewards,
  rewardTotals,
  serializeReferralPayout,
  validateReferralPayout,
  type ReferralPayout,
} from "../lib/referral-rewards";
import { mergeReferralSettings, parseReferralSettingsFile, rewardsFor, validateReferralSettings } from "../lib/referral-settings";

const REF = "user_RRRRRRRRRRRR";
const BUYER = "user_BBBBBBBBBBBB";
const DAY = 86_400_000;
const T0 = Date.parse("2027-01-20T12:00:00Z");

const settings = validateReferralSettings({
  rewards: {
    holdDays: 14,
    referrer: [
      { from: new Date("2026-12-01"), amount: 20 },
      { from: "2027-06-01", amount: 10 },
    ],
    referred: [{ from: "2026-12-01", amount: 20 }],
  },
});

const ADMIN = "owner@example.com";

type Rec = EnrollmentRecord & { refund?: RefundRecord };
let n = 0;
function rec(over: Partial<Rec>): Rec {
  n++;
  return {
    email: `p${n}@example.com`,
    offering: "course-a",
    paidAt: new Date(T0).toISOString(),
    amount: 40000,
    currency: "usd",
    stripeSession: `cs_test_${String(n).padStart(12, "0")}`,
    source: "stripe",
    ...over,
  };
}

describe("reward settings (rewards: in config/referrals.yaml)", () => {
  it("defaults to no rewards", () => {
    const s = validateReferralSettings({});
    assert.deepEqual(rewardsFor(s, "x"), { holdDays: 14, cashbackDays: 180, referrer: [], referred: [] });
  });
  it("reads dated rates and picks the one in force", () => {
    const r = rewardsFor(settings, "course-a");
    assert.equal(rateAt(r.referrer, Date.parse("2026-11-30T23:59:59Z")), 0);
    assert.equal(rateAt(r.referrer, Date.parse("2026-12-01T00:00:00Z")), 2000);
    assert.equal(rateAt(r.referrer, Date.parse("2027-06-01T00:00:00Z")), 1000);
  });
  it("rejects bad values", () => {
    assert.throws(() => validateReferralSettings({ rewards: { holdDays: 0 } }), /holdDays/);
    assert.throws(() => validateReferralSettings({ rewards: { cashbackDays: 400 } }), /cashbackDays/);
    assert.throws(() => validateReferralSettings({ rewards: { referrer: [{ from: "soon", amount: 5 }] } }), /from/);
    assert.throws(() => validateReferralSettings({ rewards: { referrer: [{ from: "2027-01-01", amount: 19.999 }] } }), /amount/);
    assert.throws(() => validateReferralSettings({ rewards: { referrer: [{ from: "2027-01-01", amount: 5 }, { from: "2026-01-01", amount: 5 }] } }), /later/);
    assert.throws(() => validateReferralSettings({ rewards: { bonus: 1 } }), /not a known setting/);
  });
  it("a course overrides single keys; later files win per key", () => {
    const s = mergeReferralSettings([
      parseReferralSettingsFile({ rewards: { holdDays: 30, referred: [{ from: "2026-01-01", amount: 20 }] }, offerings: { "course-b": { rewards: { holdDays: 7 } } } }),
      parseReferralSettingsFile({ rewards: { cashbackDays: 0 }, offerings: { "course-b": { windowDays: 10 } } }),
    ]);
    assert.equal(rewardsFor(s, "course-a").holdDays, 30);
    assert.equal(rewardsFor(s, "course-a").cashbackDays, 0);
    assert.equal(rewardsFor(s, "course-b").holdDays, 7);
    assert.equal(rewardsFor(s, "course-b").referred[0]!.amountMinor, 2000);
    assert.equal(s.offerings["course-b"]!.windowDays, 10);
  });
});

describe("the referred buyer's discount", () => {
  it("is a fixed amount under the usual limits", () => {
    const rule = referralDiscountRule(settings, "course-a", T0)!;
    assert.equal(rule.amountMinor, 2000);
    const config = validateDiscountsContent({ limits: { maxAmount: 15 } });
    const q = quote({ ...config, discounts: [rule] }, {
      offeringSlug: "course-a",
      listMinor: 40000,
      email: "b@example.com",
      groups: new Set(),
      codes: [],
      nowMs: T0,
      usesById: new Map(),
      usesByIdAndEmail: new Map(),
    });
    assert.equal(q.totalMinor, 40000 - 1500);
    assert.deepEqual(q.applied.map((a) => a.id), ["referral"]);
  });
  it("none before the first rate", () => {
    assert.equal(referralDiscountRule(settings, "course-a", Date.parse("2026-01-01")), null);
  });
  it("its id is reserved in discounts.yaml", () => {
    assert.throws(() => validateDiscountsContent({ discounts: [{ id: "referral", amount: 5 }] }), /reserved/);
  });
});

describe("the reward ledger", () => {
  const rulesFor = (o: string) => rewardsFor(settings, o);
  it("holds, then is due; refunded purchases earn nothing; paid ones show the payout", () => {
    const holding = rec({ referredBy: REF, userId: BUYER });
    const due = rec({ referredBy: REF, paidAt: new Date(T0 - 20 * DAY).toISOString() });
    const voided = rec({ referredBy: REF, refund: { stripeSession: "x", offering: "course-a", refundedAt: new Date(T0).toISOString(), source: "stripe" } });
    const paidThenRefunded = rec({ referredBy: REF, paidAt: new Date(T0 - 40 * DAY).toISOString(), refund: { stripeSession: "y", offering: "course-a", refundedAt: new Date(T0).toISOString(), source: "stripe" } });
    const noRef = rec({});
    const payout: ReferralPayout = {
      referredSession: paidThenRefunded.stripeSession,
      offering: "course-a",
      referrer: REF,
      amount: 2000,
      currency: "usd",
      method: "manual",
      paidAt: new Date(T0 - 10 * DAY).toISOString(),
      source: "platform",
    };
    const rows = referralRewards([holding, due, voided, paidThenRefunded, noRef], new Map([[payout.referredSession, payout]]), rulesFor, T0 + DAY);
    const by = new Map(rows.map((r) => [r.referredSession, r]));
    assert.equal(rows.length, 4);
    assert.equal(by.get(holding.stripeSession)!.status, "holding");
    assert.equal(by.get(due.stripeSession)!.status, "due");
    assert.equal(by.get(voided.stripeSession)!.status, "void");
    assert.equal(by.get(paidThenRefunded.stripeSession)!.status, "paid");
    assert.equal(by.get(paidThenRefunded.stripeSession)!.refundedAfterPayout, true);
    // The reward paid for the refunded purchase is taken off the next due one.
    assert.equal(by.get(due.stripeSession)!.offsetMinor, 2000);
    assert.deepEqual(rewardTotals(rows), { holding: { usd: 2000 }, due: { usd: 0 }, paid: { usd: 2000 } });
  });
  it("is due holdDays after the course starts, or after the payment for late joiners; waits without a start", () => {
    const start = Date.parse("2027-02-06T00:00:00Z"); // a Saturday
    const early = rec({ referredBy: REF, offering: "spring", paidAt: "2027-01-10T10:00:00Z" });
    const late = rec({ referredBy: REF, offering: "spring", paidAt: "2027-02-20T10:00:00Z" });
    const noDate = rec({ referredBy: REF, offering: "someday", paidAt: "2027-01-10T10:00:00Z" });
    const startOf = (o: string) => (o === "spring" ? start : null);
    const rows = referralRewards([early, late, noDate], new Map(), rulesFor, Date.parse("2027-02-21T00:00:00Z"), startOf);
    const by = new Map(rows.map((r) => [r.referredSession, r]));
    assert.equal(by.get(early.stripeSession)!.dueAtMs, Date.parse("2027-02-20T00:00:00Z"));
    assert.equal(by.get(early.stripeSession)!.status, "due");
    assert.equal(by.get(late.stripeSession)!.dueAtMs, Date.parse("2027-03-06T10:00:00Z"));
    assert.equal(by.get(late.stripeSession)!.status, "holding");
    assert.equal(by.get(noDate.stripeSession)!.dueAtMs, null);
    assert.equal(by.get(noDate.stripeSession)!.status, "holding");
    assert.equal(courseStartMs("2027-02-06"), start);
    assert.equal(courseStartMs("soon"), null);
  });
  it("takes a refunded paid reward off later rewards until it is made up, then pays in full", () => {
    const paidAt = new Date(T0 - 60 * DAY).toISOString();
    const refunded = rec({ referredBy: REF, paidAt, amount: 3000, refund: { stripeSession: "y", offering: "course-a", refundedAt: new Date(T0).toISOString(), source: "stripe" } });
    const pay = (session: string, amount: number, offset?: number): ReferralPayout => ({
      referredSession: session, offering: "course-a", referrer: REF, amount, currency: "usd", method: amount ? "manual" : "offset", paidAt, source: "platform", ...(offset ? { offset } : {}),
    });
    const a = rec({ referredBy: REF, paidAt: new Date(T0 - 40 * DAY).toISOString() });
    const b = rec({ referredBy: REF, paidAt: new Date(T0 - 30 * DAY).toISOString() });
    const c = rec({ referredBy: REF, paidAt: new Date(T0 - 20 * DAY).toISOString() });
    const payouts = new Map([[refunded.stripeSession, pay(refunded.stripeSession, 2000)]]);
    let rows = referralRewards([refunded, a, b, c], payouts, rulesFor, T0);
    const amt = (rs: typeof rows, r: Rec) => rs.find((x) => x.referredSession === r.stripeSession)!;
    assert.deepEqual([amt(rows, a).amountMinor, amt(rows, b).amountMinor, amt(rows, c).amountMinor], [0, 2000, 2000]);
    // `a` settled by offset: the debt is made up, `b` and `c` are paid in full.
    payouts.set(a.stripeSession, pay(a.stripeSession, 0, 2000));
    rows = referralRewards([refunded, a, b, c], payouts, rulesFor, T0);
    assert.equal(amt(rows, a).status, "paid");
    assert.deepEqual([amt(rows, b).amountMinor, amt(rows, c).amountMinor], [2000, 2000]);
    assert.throws(() => validateReferralPayout({ ...pay("cs_test_ABCDEFGHIJKL", 0), method: "offset" }), /offset/);
  });
  it("uses the rate of the referred payment's day, at most what was paid", () => {
    const late = rec({ referredBy: REF, paidAt: "2027-07-01T00:00:00Z" });
    const cheap = rec({ referredBy: REF, amount: 500 });
    const early = rec({ referredBy: REF, paidAt: "2026-11-01T00:00:00Z" });
    const rows = referralRewards([late, cheap, early], new Map(), rulesFor, T0);
    assert.deepEqual(
      rows.map((r) => [r.referredSession, r.amountMinor]),
      [
        [cheap.stripeSession, 500],
        [late.stripeSession, 1000],
      ]
    );
  });
});

describe("payout records", () => {
  it("round-trip through YAML and keep no personal data", () => {
    const p: ReferralPayout = {
      referredSession: "cs_live_ABCDEFGHIJKL",
      offering: "course-a",
      referrer: REF,
      amount: 2000,
      currency: "usd",
      method: "cashback",
      paidAt: "2027-01-01T00:00:00.000Z",
      cashback: { stripeSession: "cs_live_MNOPQRSTUVWX", refund: "re_ABCDEFGHIJKLMN" },
      source: "platform",
    };
    const text = serializeReferralPayout(p);
    assert.deepEqual(validateReferralPayout(yaml.parse(text)), p);
    assert.doesNotMatch(text, /@/);
    assert.equal(referralPayoutPath(p.referredSession), "config/referral-payouts/cs_live_ABCDEFGHIJKL.yaml");
    assert.throws(() => referralPayoutPath("../x"));
    assert.throws(() => validateReferralPayout({ ...p, cashback: undefined }), /cashback/);
  });
});

describe("cashback", () => {
  it("only onto the referrer's own recent platform payments, newest first", () => {
    const mineOld = rec({ userId: REF, paidAt: new Date(T0 - 200 * DAY).toISOString() });
    const mineNew = rec({ userId: REF, paidAt: new Date(T0 - 5 * DAY).toISOString() });
    const mineMid = rec({ userId: REF, paidAt: new Date(T0 - 50 * DAY).toISOString() });
    const mineEur = rec({ userId: REF, currency: "eur" });
    const refunded = rec({ userId: REF, refund: { stripeSession: "z", offering: "course-a", refundedAt: new Date(T0).toISOString(), source: "stripe" } });
    const other = rec({ userId: BUYER });
    const c = cashbackCandidates([mineOld, mineNew, mineMid, mineEur, refunded, other], REF, "usd", 180, T0);
    assert.deepEqual(c.map((r) => r.stripeSession), [mineNew.stripeSession, mineMid.stripeSession]);
    assert.deepEqual(cashbackCandidates([mineNew], REF, "usd", 0, T0), []);
  });
  it("never refunds a payment in full", () => {
    assert.equal(cashbackRoom(40000, 0), 39900);
    assert.equal(cashbackRoom(40000, 39950), 0);
  });

  /** A fake Stripe with the referrer's payments; refunds are kept per payment intent. */
  /** Our checkout metadata for a record (customer "c"), as Stripe keeps it. */
  const metaOf = (r: Rec, customer = "c") => ({
    source: "course-platform",
    customer,
    offering: r.offering,
    user_id: r.userId ?? BUYER,
    email: r.email,
    ...(r.referredBy ? { referred_by: r.referredBy } : {}),
  });

  function fakeStripe(payments: Record<string, { pi: string; amount: number; metadata?: Record<string, string> }>) {
    const refunds = new Map<string, { id: string; amount: number; metadata: Record<string, string>; status: string; created: number }[]>();
    const keys = new Map<string, string>();
    const calls = { refunds: 0, nextStatus: "succeeded" };
    const stripe = {
      checkout: { sessions: { retrieve: async (id: string) => ({ id, payment_intent: payments[id]!.pi, metadata: payments[id]!.metadata ?? null }) } },
      paymentIntents: {
        retrieve: async (pi: string) => {
          const p = Object.values(payments).find((x) => x.pi === pi)!;
          const refunded = (refunds.get(pi) ?? []).reduce((s, r) => s + r.amount, 0);
          return { id: pi, latest_charge: { amount: p.amount, amount_refunded: refunded, refunded: refunded >= p.amount, paid: true, disputed: false, currency: "usd" } };
        },
      },
      refunds: {
        list: ({ payment_intent }: { payment_intent: string }) => ({ autoPagingToArray: async () => refunds.get(payment_intent) ?? [] }),
        create: async (params: { payment_intent: string; amount: number; metadata: Record<string, string> }, opts: { idempotencyKey: string }) => {
          const existing = keys.get(opts.idempotencyKey);
          if (existing) return [...refunds.values()].flat().find((r) => r.id === existing)!;
          calls.refunds++;
          const r = { id: `re_${"X".repeat(10)}${calls.refunds}`, amount: params.amount, metadata: params.metadata, status: calls.nextStatus, created: T0 / 1000 };
          calls.nextStatus = "succeeded";
          refunds.set(params.payment_intent, [...(refunds.get(params.payment_intent) ?? []), r]);
          keys.set(opts.idempotencyKey, r.id);
          return r;
        },
      },
    };
    return { stripe: stripe as never, refunds, calls };
  }

  function setup(referrerPaidMinor = 40000) {
    const mine = rec({ userId: REF, paidAt: new Date(T0 - 30 * DAY).toISOString(), amount: referrerPaidMinor });
    const referred = rec({ referredBy: REF, paidAt: new Date(T0 - 20 * DAY).toISOString() });
    const referred2 = rec({ referredBy: REF, paidAt: new Date(T0 - 19 * DAY).toISOString() });
    const records = [mine, referred, referred2];
    const fake = fakeStripe({
      [mine.stripeSession]: { pi: "pi_REFERRER0001", amount: referrerPaidMinor, metadata: metaOf(mine) },
      [referred.stripeSession]: { pi: "pi_REFERRED0001", amount: 40000, metadata: metaOf(referred) },
      [referred2.stripeSession]: { pi: "pi_REFERRED0002", amount: 40000, metadata: metaOf(referred2) },
    });
    const written: ReferralPayout[] = [];
    const deps = {
      stripe: fake.stripe,
      nowMs: T0,
      settings,
      records,
      rewards: referralRewards(records, new Map(), (o) => rewardsFor(settings, o), T0),
      write: async (_c: string, p: ReferralPayout) => (written.some((w) => w.referredSession === p.referredSession) ? "exists" : (written.push(p), "created")) as "created" | "exists",
      recorded: async (_c: string, s: string) => written.some((w) => w.referredSession === s),
      // A lock as Redis gives (here: always free), and an admin who sees every course.
      lock: async <T,>(_key: string, fn: () => Promise<T>): Promise<T | "busy"> => fn(),
      canSee: (_offering: string) => true,
    };
    return { mine, referred, referred2, fake, written, deps };
  }

  it("never touches a payment that isn't this customer's own checkout of that course and user", async () => {
    // A forged record in this customer's repo names another customer's payment, or a session of
    // another user: no cashback goes onto it, and a referral Stripe doesn't confirm isn't due.
    for (const metadata of [
      (m: Rec) => metaOf(m, "other-customer"),
      (m: Rec) => ({ ...metaOf(m), user_id: BUYER }),
      (m: Rec) => ({ ...metaOf(m), offering: "course-b" }),
      () => ({}),
    ]) {
      const { mine, referred, fake, deps } = setup();
      const stripe = fake.stripe as unknown as { checkout: { sessions: { retrieve: (id: string) => Promise<object> } } };
      const orig = stripe.checkout.sessions.retrieve;
      stripe.checkout.sessions.retrieve = async (id: string) => (id === mine.stripeSession ? { ...(await orig(id)), metadata: metadata(mine) } : orig(id));
      const res = await payRewardAsCashback("c", referred.stripeSession, ADMIN, deps);
      assert.equal(res.result, "no-cashback");
      assert.equal(fake.calls.refunds, 0);
    }
    const { referred, fake, deps } = setup();
    const stripe = fake.stripe as unknown as { checkout: { sessions: { retrieve: (id: string) => Promise<object> } } };
    const orig = stripe.checkout.sessions.retrieve;
    stripe.checkout.sessions.retrieve = async (id: string) => (id === referred.stripeSession ? { ...(await orig(id)), metadata: metaOf(referred, "other-customer") } : orig(id));
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, deps), { result: "not-due" });
    assert.equal(fake.calls.refunds, 0);
  });

  it("pays a due reward as a tagged partial refund, once", async () => {
    const { mine, referred, fake, written, deps } = setup();
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, deps), { result: "paid", method: "cashback" });
    const r = fake.refunds.get("pi_REFERRER0001")!;
    assert.equal(r.length, 1);
    assert.equal(r[0]!.amount, 2000);
    assert.deepEqual(r[0]!.metadata, { kind: REWARD_REFUND_KIND, referred_session: referred.stripeSession, offering: "course-a", offset: "0" });
    assert.equal(written[0]!.method, "cashback");
    assert.equal(written[0]!.cashback!.stripeSession, mine.stripeSession);
    // Again (record not deployed yet): seen as paid, no second refund.
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, deps), { result: "already-paid" });
    assert.equal(fake.calls.refunds, 1);
  });
  it("finds a cashback whose record wasn't written, and only records it", async () => {
    const { referred, fake, written, deps } = setup();
    const failing = { ...deps, write: async () => Promise.reject(new Error("GitHub down")) };
    await assert.rejects(payRewardAsCashback("c", referred.stripeSession, ADMIN, failing), /was sent but its record could not be written/);
    assert.equal(written.length, 0);
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, deps), { result: "already-paid" });
    assert.equal(fake.calls.refunds, 1);
    assert.equal(written[0]!.method, "cashback");
  });
  it("leaves it for paying by hand when no payment has room", async () => {
    const { referred, fake, deps } = setup(2050);
    const r = await payRewardAsCashback("c", referred.stripeSession, ADMIN, deps);
    assert.equal(r.result, "no-cashback");
    assert.equal(fake.calls.refunds, 0);
    assert.deepEqual(await markRewardPaidManually("c", referred.stripeSession, deps), { result: "paid", method: "manual" });
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, deps), { result: "already-paid" });
  });
  it("without a shared lock (no Redis) no new cashback is sent; marking paid by hand still works", async () => {
    const { referred, fake, written, deps } = setup();
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, { ...deps, lock: null }), { result: "no-lock" });
    assert.equal(fake.calls.refunds, 0);
    assert.equal(written.length, 0);
    assert.deepEqual(await markRewardPaidManually("c", referred.stripeSession, { ...deps, lock: null }), { result: "paid", method: "manual" });
  });
  it("without a shared lock, a cashback Stripe already made is still recorded", async () => {
    const { referred, fake, written, deps } = setup();
    await assert.rejects(payRewardAsCashback("c", referred.stripeSession, ADMIN, { ...deps, write: async () => Promise.reject(new Error("down")) }));
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, { ...deps, lock: null }), { result: "already-paid" });
    assert.equal(fake.calls.refunds, 1);
    assert.equal(written[0]!.method, "cashback");
  });
  it("without a shared lock, an offset (nothing sent) is still recorded", async () => {
    const { referred, fake, written, deps } = setup();
    const refundedPaid = rec({ referredBy: REF, paidAt: new Date(T0 - 60 * DAY).toISOString(), refund: { stripeSession: "y", offering: "course-a", refundedAt: new Date(T0).toISOString(), source: "stripe" } });
    const earlier: ReferralPayout = { referredSession: refundedPaid.stripeSession, offering: "course-a", referrer: REF, amount: 2000, currency: "usd", method: "manual", paidAt: new Date(T0 - 40 * DAY).toISOString(), source: "platform" };
    const records = [...deps.records, refundedPaid];
    const rewards = referralRewards(records, new Map([[earlier.referredSession, earlier]]), (o) => rewardsFor(settings, o), T0);
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, { ...deps, records, rewards, lock: null }), { result: "paid", method: "offset" });
    assert.equal(fake.calls.refunds, 0);
    assert.equal(written[0]!.method, "offset");
  });
  it("puts a cashback only onto a payment of a course the admin may see, but still finds an earlier one anywhere", async () => {
    const { mine, referred, fake, written, deps } = setup();
    // The referrer's newest payment is for another course of this customer, one this admin can't see.
    const other = rec({ userId: REF, offering: "course-b", paidAt: new Date(T0 - 2 * DAY).toISOString() });
    const stripe = fake.stripe as unknown as { checkout: { sessions: { retrieve: (id: string) => Promise<object> } }; paymentIntents: { retrieve: (pi: string) => Promise<object> } };
    const [origSession, origPi] = [stripe.checkout.sessions.retrieve, stripe.paymentIntents.retrieve];
    stripe.checkout.sessions.retrieve = async (id: string) => (id === other.stripeSession ? { id, payment_intent: "pi_OTHERCOURSE1", metadata: metaOf(other) } : origSession(id));
    stripe.paymentIntents.retrieve = async (pi: string) =>
      pi === "pi_OTHERCOURSE1"
        ? { id: pi, latest_charge: { amount: 40000, amount_refunded: (fake.refunds.get(pi) ?? []).reduce((s, r) => s + r.amount, 0), refunded: false, paid: true, disputed: false, currency: "usd" } }
        : origPi(pi);
    const records = [...deps.records, other];
    const onlyA = { ...deps, records, canSee: (o: string) => o === "course-a" };
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, onlyA), { result: "paid", method: "cashback" });
    assert.equal(fake.refunds.get("pi_OTHERCOURSE1"), undefined);
    assert.equal(fake.refunds.get("pi_REFERRER0001")!.length, 1);
    assert.equal(written[0]!.cashback!.stripeSession, mine.stripeSession);
    // Nothing visible to take it: no cashback, nothing sent.
    const { referred: r2, fake: f2, deps: d2 } = setup();
    assert.equal((await payRewardAsCashback("c", r2.stripeSession, ADMIN, { ...d2, canSee: () => false })).result, "no-cashback");
    assert.equal(f2.calls.refunds, 0);
    // An earlier cashback on a payment the admin can't see is still found: recorded, not paid twice.
    const { referred: r3, fake: f3, written: w3, deps: d3 } = setup();
    await assert.rejects(payRewardAsCashback("c", r3.stripeSession, ADMIN, { ...d3, write: async () => Promise.reject(new Error("down")) }));
    assert.deepEqual(await payRewardAsCashback("c", r3.stripeSession, ADMIN, { ...d3, canSee: () => false }), { result: "already-paid" });
    assert.equal(f3.calls.refunds, 1);
    assert.equal(w3[0]!.method, "cashback");
  });
  it("marking paid by hand records a cashback found on Stripe instead", async () => {
    const { referred, written, deps } = setup();
    await assert.rejects(payRewardAsCashback("c", referred.stripeSession, ADMIN, { ...deps, write: async () => Promise.reject(new Error("down")) }));
    assert.deepEqual(await markRewardPaidManually("c", referred.stripeSession, deps), { result: "already-paid" });
    assert.equal(written[0]!.method, "cashback");
  });
  it("two rewards paid at once never refund the referrer's payment in full", async () => {
    const { referred, referred2, fake, deps } = setup(4050);
    // A shared lock, as Redis gives across server instances.
    const held = new Set<string>();
    const lock = async <T,>(key: string, fn: () => Promise<T>): Promise<T | "busy"> => {
      while (held.has(key)) await new Promise((r) => setTimeout(r, 1));
      held.add(key);
      try {
        return await fn();
      } finally {
        held.delete(key);
      }
    };
    const results = await Promise.all([referred, referred2].map((r) => payRewardAsCashback("c", r.stripeSession, ADMIN, { ...deps, lock })));
    assert.deepEqual(results.map((r) => r.result).sort(), ["no-cashback", "paid"]);
    assert.equal(fake.calls.refunds, 1);
  });
  it("checks the referred purchase on Stripe: a refund since the deploy holds the reward", async () => {
    const { referred, fake, written, deps } = setup();
    fake.refunds.set("pi_REFERRED0001", [{ id: "re_BYOWNER00001", amount: 40000, metadata: {}, status: "succeeded", created: T0 / 1000 }]);
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, deps), { result: "not-due" });
    assert.deepEqual(await markRewardPaidManually("c", referred.stripeSession, deps), { result: "not-due" });
    assert.equal(fake.calls.refunds, 0);
    assert.equal(written.length, 0);
  });
  it("records a cashback only once Stripe says it succeeded; a failed one is tried again", async () => {
    const { referred, fake, written, deps } = setup();
    fake.calls.nextStatus = "pending";
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, deps), { result: "pending" });
    assert.equal(written.length, 0);
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, deps), { result: "pending" });
    assert.deepEqual(await markRewardPaidManually("c", referred.stripeSession, deps), { result: "pending" });
    fake.refunds.get("pi_REFERRER0001")![0]!.status = "failed";
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, deps), { result: "paid", method: "cashback" });
    assert.equal(fake.calls.refunds, 2);
    assert.equal(written.length, 1);
  });
  it("a referral cashback on the referred purchase (they referred someone too) doesn't hold the reward", async () => {
    const { referred, fake, deps } = setup();
    fake.refunds.set("pi_REFERRED0001", [{ id: "re_THEIRCASH0001", amount: 2000, metadata: { kind: REWARD_REFUND_KIND, referred_session: "cs_test_other0000001" }, status: "succeeded", created: T0 / 1000 }]);
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, deps), { result: "paid", method: "cashback" });
  });
  it("finds an earlier cashback on a payment that was refunded since", async () => {
    const { mine, referred, fake, written, deps } = setup();
    await assert.rejects(payRewardAsCashback("c", referred.stripeSession, ADMIN, { ...deps, write: async () => Promise.reject(new Error("down")) }));
    const refundedMine = { ...mine, refund: { stripeSession: mine.stripeSession, offering: "course-a", refundedAt: new Date(T0).toISOString(), source: "stripe" as const } };
    const records = deps.records.map((r) => (r === mine ? refundedMine : r));
    assert.deepEqual(await markRewardPaidManually("c", referred.stripeSession, { ...deps, records }), { result: "already-paid" });
    assert.equal(written[0]!.method, "cashback");
    assert.equal(fake.calls.refunds, 1);
  });
  it("a cashback and a mark by hand of the same reward don't both go through", async () => {
    const { referred, fake, written, deps } = setup();
    const held = new Set<string>();
    const lock = async <T,>(key: string, fn: () => Promise<T>): Promise<T | "busy"> => {
      while (held.has(key)) await new Promise((r) => setTimeout(r, 1));
      held.add(key);
      try {
        return await fn();
      } finally {
        held.delete(key);
      }
    };
    const d = { ...deps, lock };
    const results = await Promise.all([payRewardAsCashback("c", referred.stripeSession, ADMIN, d), markRewardPaidManually("c", referred.stripeSession, d)]);
    assert.deepEqual(results.map((r) => r.result), ["paid", "already-paid"]);
    assert.equal(written.length, 1);
    assert.equal(fake.calls.refunds, 1);
  });
  it("recovers a cashback sent before the referred purchase was refunded", async () => {
    const { referred, written, deps } = setup();
    await assert.rejects(payRewardAsCashback("c", referred.stripeSession, ADMIN, { ...deps, write: async () => Promise.reject(new Error("down")) }));
    const refunded = { ...referred, refund: { stripeSession: referred.stripeSession, offering: "course-a", refundedAt: new Date(T0).toISOString(), source: "stripe" as const } };
    const records = deps.records.map((r) => (r === referred ? refunded : r));
    const rewards = referralRewards(records, new Map(), (o) => rewardsFor(settings, o), T0);
    assert.equal(rewards.find((r) => r.referredSession === referred.stripeSession)!.status, "void");
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, { ...deps, records, rewards }), { result: "already-paid" });
    assert.equal(written[0]!.method, "cashback");
  });
  it("says so when the Stripe key can't read payments, and records nothing", async () => {
    const { referred, written, deps } = setup();
    const denied = Object.assign(new Error("no permission"), { type: "StripePermissionError" });
    const stripe = { ...(deps.stripe as object), paymentIntents: { retrieve: async () => Promise.reject(denied) } } as never;
    const r = await markRewardPaidManually("c", referred.stripeSession, { ...deps, stripe });
    assert.equal(r.result, "unavailable");
    assert.equal(written.length, 0);
  });
  it("recovers a cashback with what was sent then, not today's offset", async () => {
    const { referred, written, deps } = setup();
    await assert.rejects(payRewardAsCashback("c", referred.stripeSession, ADMIN, { ...deps, write: async () => Promise.reject(new Error("down")) }));
    // Since then another referred purchase was refunded after payout: today's row would show an offset.
    const refundedPaid = rec({ referredBy: REF, paidAt: new Date(T0 - 60 * DAY).toISOString(), refund: { stripeSession: "y", offering: "course-a", refundedAt: new Date(T0).toISOString(), source: "stripe" } });
    const earlier: ReferralPayout = { referredSession: refundedPaid.stripeSession, offering: "course-a", referrer: REF, amount: 2000, currency: "usd", method: "manual", paidAt: new Date(T0 - 40 * DAY).toISOString(), source: "platform" };
    const records = [...deps.records, refundedPaid];
    const rewards = referralRewards(records, new Map([[earlier.referredSession, earlier]]), (o) => rewardsFor(settings, o), T0);
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, { ...deps, records, rewards }), { result: "already-paid" });
    assert.deepEqual([written[0]!.amount, written[0]!.offset], [2000, undefined]);
  });
  it("records an offset instead of paying when the whole reward is owed back", async () => {
    const { referred, fake, written, deps } = setup();
    const refundedPaid = rec({ referredBy: REF, paidAt: new Date(T0 - 60 * DAY).toISOString(), refund: { stripeSession: "y", offering: "course-a", refundedAt: new Date(T0).toISOString(), source: "stripe" } });
    const earlier: ReferralPayout = { referredSession: refundedPaid.stripeSession, offering: "course-a", referrer: REF, amount: 2000, currency: "usd", method: "manual", paidAt: new Date(T0 - 40 * DAY).toISOString(), source: "platform" };
    const records = [...deps.records, refundedPaid];
    const rewards = referralRewards(records, new Map([[earlier.referredSession, earlier]]), (o) => rewardsFor(settings, o), T0);
    assert.deepEqual(await payRewardAsCashback("c", referred.stripeSession, ADMIN, { ...deps, records, rewards }), { result: "paid", method: "offset" });
    assert.equal(fake.calls.refunds, 0);
    assert.deepEqual([written[0]!.method, written[0]!.amount, written[0]!.offset], ["offset", 0, 2000]);
  });
  it("doesn't pay rewards still in the hold", async () => {
    const { deps } = setup();
    const fresh = rec({ referredBy: REF, paidAt: new Date(T0 - DAY).toISOString() });
    const records = [...deps.records, fresh];
    const d = { ...deps, records, rewards: referralRewards(records, new Map(), (o) => rewardsFor(settings, o), T0) };
    assert.deepEqual(await payRewardAsCashback("c", fresh.stripeSession, ADMIN, d), { result: "not-due" });
    assert.deepEqual(await markRewardPaidManually("c", fresh.stripeSession, d), { result: "not-due" });
  });
});
