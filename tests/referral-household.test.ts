import assert from "node:assert/strict";
import { describe, it } from "node:test";
import yaml from "yaml";
import type { Credit } from "../lib/credits";
import type { EnrollmentRecord, RefundRecord } from "../lib/enrollment-records";
import { householdHostKey, type HouseholdEvent } from "../lib/household";
import { householdPurchaseCheck, referralHouseholds, rewardsEndedByApproval, sameHousehold } from "../lib/referral-household";
import { markRewardPaidManually, payRewardAsCashback, payRewardAsCredit, REWARD_REFUND_KIND } from "../lib/referral-payouts";
import { referralRewards, referrerRewardsText, rewardByHand, serializeReferralPayout, validateReferralPayout, rewardTotals, type ReferralPayout } from "../lib/referral-rewards";
import { rewardsFor, validateReferralSettings } from "../lib/referral-settings";

const PAYER = "user_PPPPPPPPPPPP";
const MEMBER = "user_MMMMMMMMMMMM";
const OTHER = "user_OOOOOOOOOOOO";
const DAY = 86_400_000;
const T0 = Date.parse("2027-01-20T12:00:00Z");
const ADMIN = "owner@mail.net";
const settings = validateReferralSettings({ rewards: { holdDays: 14, referrer: [{ from: "2026-12-01", amount: 20 }] } });
const rulesFor = (o: string) => rewardsFor(settings, o);
const money = (m: Record<string, number>) => Object.values(m).map((v) => `$${v / 100}`).join(" + ");

type Rec = EnrollmentRecord & { refund?: RefundRecord };
const S = (n: number) => `cs_test_${String(n).padStart(12, "0")}`;
const rec = (n: number, over: Partial<Rec>): Rec => ({
  email: `p${n}@mail.net`,
  offering: "course-a",
  paidAt: new Date(T0 - 30 * DAY).toISOString(),
  amount: 40000,
  currency: "usd",
  stripeSession: S(n),
  source: "stripe",
  ...over,
});
const ev = (session: string, email: string, over: Partial<HouseholdEvent> = {}): HouseholdEvent => ({
  stripeSession: session,
  offering: "course-a",
  kind: "approve",
  email,
  relation: "spouse",
  at: new Date(T0 - 25 * DAY).toISOString(),
  by: ADMIN,
  ...over,
});
const refundOf = (r: Rec): RefundRecord => ({ stripeSession: r.stripeSession, offering: r.offering, refundedAt: new Date(T0).toISOString(), source: "stripe" });

/** The payer's own payment for course A: the household's. */
const payment = rec(1, { email: "payer@mail.net", userId: PAYER });

describe("sameHousehold (#24)", () => {
  const households = (events: HouseholdEvent[], payments: Rec[] = [payment]) => referralHouseholds(events, payments);
  const approved = households([ev(S(1), "member@mail.net")]);
  it("payer and member, in both directions", () => {
    assert.equal(sameHousehold(["payer@mail.net"], ["member@mail.net"], approved), true);
    assert.equal(sameHousehold(["member@mail.net"], ["payer@mail.net"], approved), true);
  });
  it("two members of one payer, also approved on payments for different courses", () => {
    const both = households([ev(S(1), "member@mail.net"), ev(S(1), "kid@mail.net", { relation: "child" })]);
    assert.equal(sameHousehold(["member@mail.net"], ["kid@mail.net"], both), true);
    const paymentB = rec(2, { email: "Payer@Mail.net", userId: PAYER, offering: "course-b" });
    const twoCourses = households([ev(S(1), "member@mail.net"), ev(S(2), "kid@mail.net", { offering: "course-b" })], [payment, paymentB]);
    assert.equal(sameHousehold(["member@mail.net"], ["kid@mail.net"], twoCourses), true);
  });
  it("a host who didn't pay through the site", () => {
    const host = "host@mail.net";
    const h = households([ev(householdHostKey("course-a", host), "member@mail.net", { host })]);
    assert.equal(sameHousehold([host], ["member@mail.net"], h), true);
  });
  it("a removed member still counts; a refunded payment's household too", () => {
    const events = [ev(S(1), "member@mail.net"), ev(S(1), "member@mail.net", { kind: "remove", at: new Date(T0).toISOString() })];
    assert.equal(sameHousehold(["payer@mail.net"], ["member@mail.net"], households(events)), true);
    assert.equal(sameHousehold(["payer@mail.net"], ["member@mail.net"], households(events, [{ ...payment, refund: refundOf(payment) }])), true);
  });
  it("a pending or declined request never counts", () => {
    const request = ev(S(1), "member@mail.net", { kind: "request", by: "payer" });
    assert.deepEqual(households([request]), []);
    assert.deepEqual(households([request, ev(S(1), "member@mail.net", { kind: "decline" })]), []);
  });
  it("compares any of a person's addresses, however it is spelled", () => {
    const h = households([ev(S(1), "me.member@gmail.com")]);
    assert.equal(sameHousehold(["new@mail.net", "Payer+shop@mail.net"], ["memember+x@googlemail.com"], h), true);
    assert.equal(sameHousehold(["new@mail.net"], ["me.member@gmail.com"], h), false);
  });
  it("separate households stay separate, also when one person belongs to both", () => {
    const memberPays = rec(3, { email: "member@mail.net", userId: MEMBER, offering: "course-b" });
    const h = households([ev(S(1), "member@mail.net"), ev(S(3), "cousin@mail.net", { offering: "course-b" })], [payment, memberPays]);
    assert.equal(sameHousehold(["payer@mail.net"], ["cousin@mail.net"], h), false);
    assert.equal(sameHousehold(["payer@mail.net"], ["stranger@mail.net"], h), false);
    assert.equal(sameHousehold([], ["member@mail.net"], h), false);
  });
  it("an event for another course than its payment doesn't count; without the payment record the members do", () => {
    assert.deepEqual(households([ev(S(1), "member@mail.net", { offering: "course-b" })]), []);
    const orphan = households([ev(S(9), "member@mail.net"), ev(S(9), "kid@mail.net")]);
    assert.equal(sameHousehold(["member@mail.net"], ["kid@mail.net"], orphan), true);
  });
});

/** The member bought course B through the payer's link; a stranger bought it too. */
const memberBuys = rec(2, { email: "member@mail.net", userId: MEMBER, offering: "course-b", referredBy: PAYER, paidAt: new Date(T0 - 20 * DAY).toISOString() });
const strangerBuys = rec(3, { email: "stranger@mail.net", userId: OTHER, offering: "course-b", referredBy: PAYER, paidAt: new Date(T0 - 19 * DAY).toISOString() });
const RECORDS = [payment, memberBuys, strangerBuys];
const EVENTS = [ev(S(1), "member@mail.net")];

function ledger(events: HouseholdEvent[], payouts: ReferralPayout[] = [], records: Rec[] = RECORDS, nowMs = T0) {
  const households = referralHouseholds(events, records);
  const rows = referralRewards(records, new Map(payouts.map((p) => [p.referredSession, p])), rulesFor, nowMs, undefined, householdPurchaseCheck(records, households));
  return { households, rows, row: (session: string) => rows.find((r) => r.referredSession === session)! };
}
const paidByHand = (session: string): ReferralPayout => ({ referredSession: session, offering: "course-b", referrer: PAYER, amount: 2000, currency: "usd", method: "manual", paidAt: new Date(T0 - DAY).toISOString(), source: "platform" });

describe("the reward ledger and households", () => {
  it("a purchase within the household earns nothing, whether the reward is due or in its hold", () => {
    for (const nowMs of [T0, T0 - 15 * DAY]) {
      const { row } = ledger(EVENTS, [], RECORDS, nowMs);
      assert.deepEqual([row(S(2)).status, row(S(2)).sameHousehold], ["void", true]);
    }
  });
  it("changes nothing for anyone else: the same rows and amounts as before", () => {
    const before = referralRewards(RECORDS, new Map(), rulesFor, T0);
    assert.deepEqual(ledger([]).rows, before);
    assert.deepEqual(ledger([ev(S(1), "someone@mail.net")]).rows, before);
    // A pending request, and one that was declined.
    const request = ev(S(1), "member@mail.net", { kind: "request", by: "payer" });
    assert.deepEqual(ledger([request]).rows, before);
    assert.deepEqual(ledger([request, ev(S(1), "member@mail.net", { kind: "decline" })]).rows, before);
    // The household's own row aside, the others are untouched.
    assert.deepEqual(ledger(EVENTS).row(S(3)), before.find((r) => r.referredSession === S(3)));
  });
  it("a removed member still counts; deleting the mistaken event gives the reward back", () => {
    assert.equal(ledger([...EVENTS, ev(S(1), "member@mail.net", { kind: "remove", at: new Date(T0).toISOString() })]).row(S(2)).status, "void");
    assert.equal(ledger([]).row(S(2)).status, "due");
  });
  it("finds a person's second address through their other payments", () => {
    const second = rec(4, { email: "second@mail.net", userId: PAYER });
    const records = [...RECORDS, second];
    assert.equal(ledger([ev(S(4), "member@mail.net")], [], records).row(S(2)).sameHousehold, true);
  });
  it("approved after the reward was paid: flagged, still paid, nothing taken off later rewards", () => {
    const { row, rows } = ledger(EVENTS, [paidByHand(S(2))]);
    assert.deepEqual([row(S(2)).status, row(S(2)).sameHousehold, row(S(2)).amountMinor, row(S(2)).refundedAfterPayout], ["paid", true, 2000, false]);
    assert.deepEqual([row(S(3)).status, row(S(3)).offsetMinor, row(S(3)).amountMinor], ["due", 0, 2000]);
    assert.deepEqual(rewardTotals(rows), { holding: {}, due: { usd: 2000 }, paid: { usd: 2000 } });
  });
  it("a refunded purchase shows the refund as the reason", () => {
    const refunded = { ...memberBuys, refund: refundOf(memberBuys) };
    const r = ledger(EVENTS, [], [payment, refunded]).row(S(2));
    assert.deepEqual([r.status, r.sameHousehold], ["void", undefined]);
  });
  it("tells the referrer why in a few words, without naming anyone", () => {
    const text = referrerRewardsText(ledger(EVENTS).rows, money);
    assert.equal(text, "$20 due · no reward for a purchase within one household");
    assert.doesNotMatch(text, /@/);
    assert.equal(referrerRewardsText(ledger(EVENTS, [paidByHand(S(2))]).rows, money), "$20 paid · $20 due");
  });
});

describe("payouts and households", () => {
  /** Stripe with these records' own checkouts; refunds are kept per payment. */
  function fakeStripe(records: Rec[]) {
    const refunds = new Map<string, { id: string; amount: number; metadata: Record<string, string>; status: string; created: number }[]>();
    const pi = (session: string) => `pi_${session}`;
    const stripe = {
      checkout: {
        sessions: {
          retrieve: async (id: string) => {
            const r = records.find((x) => x.stripeSession === id)!;
            return { id, payment_intent: pi(id), metadata: { source: "course-platform", customer: "c", offering: r.offering, user_id: r.userId, email: r.email, ...(r.referredBy ? { referred_by: r.referredBy } : {}) } };
          },
        },
      },
      paymentIntents: {
        retrieve: async (id: string) => {
          const refunded = (refunds.get(id) ?? []).reduce((s, r) => s + r.amount, 0);
          return { id, latest_charge: { amount: 40000, amount_refunded: refunded, refunded: false, paid: true, disputed: false, currency: "usd" } };
        },
      },
      refunds: {
        list: ({ payment_intent }: { payment_intent: string }) => ({ autoPagingToArray: async () => refunds.get(payment_intent) ?? [] }),
        create: async (p: { payment_intent: string; amount: number; metadata: Record<string, string> }) => {
          const r = { id: "re_XXXXXXXXXXXX", amount: p.amount, metadata: p.metadata, status: "succeeded", created: T0 / 1000 };
          refunds.set(p.payment_intent, [...(refunds.get(p.payment_intent) ?? []), r]);
          return r;
        },
      },
    };
    return { stripe: stripe as never, refunds, pi };
  }

  /** `known`: the events the list is worked out from; `events`: the household now. */
  function setup(events: HouseholdEvent[], opts: { known?: HouseholdEvent[]; records?: Rec[]; verified?: Record<string, string[]> } = {}) {
    const records = opts.records ?? RECORDS;
    const fake = fakeStripe(records);
    const written: ReferralPayout[] = [];
    const credits: Credit[] = [];
    const asked: string[] = [];
    const deps = {
      stripe: fake.stripe,
      nowMs: T0,
      settings,
      records,
      rewards: ledger(opts.known ?? events, [], records).rows,
      households: referralHouseholds(events, records),
      verifiedEmails: async (userId: string) => (asked.push(userId), opts.verified?.[userId] ?? records.filter((r) => r.userId === userId).map((r) => r.email)),
      write: async (_c: string, p: ReferralPayout) => (written.push(p), "created" as const),
      recorded: async (_c: string, s: string) => written.some((w) => w.referredSession === s),
      lock: async <T,>(_key: string, fn: () => Promise<T>): Promise<T | "busy"> => fn(),
      canSee: () => true,
      readCredit: async (_c: string, id: string) => credits.find((c) => c.id === id) ?? null,
      writeCredit: async (_c: string, c: Credit) => (credits.push(c), "created" as const),
      referrerEmail: async () => "payer@mail.net",
      creditOfferings: () => "all" as const,
    };
    const nothingPaid = () => {
      assert.equal([...fake.refunds.values()].flat().length, 0);
      assert.deepEqual([written.length, credits.length], [0, 0]);
    };
    return { deps, written, credits, asked, fake, nothingPaid };
  }
  type Deps = ReturnType<typeof setup>["deps"];
  const WAYS = [
    ["cashback", (s: string, d: Deps) => payRewardAsCashback("c", s, ADMIN, d)],
    ["credit", (s: string, d: Deps) => payRewardAsCredit("c", s, ADMIN, d)],
    ["manual", (s: string, d: Deps) => markRewardPaidManually("c", s, d)],
  ] as const;

  for (const [method, pay] of WAYS) {
    describe(method, () => {
      it("pays nothing within one household, in either direction, and between two members", async () => {
        const down = setup(EVENTS);
        assert.deepEqual(await pay(S(2), down.deps), { result: "same-household" });
        down.nothingPaid();
        // The member's link, used by the payer.
        const theirs = rec(5, { email: "member@mail.net", userId: MEMBER, offering: "course-c" });
        const payerBuys = rec(6, { email: "payer@mail.net", userId: PAYER, offering: "course-c", referredBy: MEMBER, paidAt: new Date(T0 - 20 * DAY).toISOString() });
        const up = setup(EVENTS, { records: [payment, theirs, payerBuys] });
        assert.deepEqual(await pay(S(6), up.deps), { result: "same-household" });
        up.nothingPaid();
        // One member's link, used by another.
        const kidBuys = rec(7, { email: "kid@mail.net", userId: OTHER, offering: "course-c", referredBy: MEMBER, paidAt: new Date(T0 - 20 * DAY).toISOString() });
        const across = setup([...EVENTS, ev(S(1), "kid@mail.net")], { records: [payment, theirs, kidBuys] });
        assert.deepEqual(await pay(S(7), across.deps), { result: "same-household" });
        across.nothingPaid();
      });
      it("finds a household only Clerk's verified addresses show", async () => {
        // The household was approved with an address neither person paid with.
        const events = [ev(S(1), "second@mail.net")];
        const t = setup(events, { verified: { [MEMBER]: ["member@mail.net", "second@mail.net"] } });
        assert.equal(t.deps.rewards.find((r) => r.referredSession === S(2))!.status, "due");
        assert.deepEqual(await pay(S(2), t.deps), { result: "same-household" });
        t.nothingPaid();
        assert.deepEqual(t.asked.sort(), [MEMBER, PAYER].sort());
      });
      it("pays nothing and says so when Clerk doesn't answer", async () => {
        const t = setup([ev(S(1), "someone@mail.net")]);
        const down = { ...t.deps, verifiedEmails: async () => Promise.reject(new Error("timeout")) };
        assert.deepEqual(await pay(S(2), down), { result: "household-unchecked" });
        t.nothingPaid();
        // Once it answers, the reward is paid.
        assert.deepEqual(await pay(S(2), t.deps), { result: "paid", method });
      });
      it("pays nothing when no address of the referrer's is left to compare", async () => {
        const gone = setup([ev(S(1), "someone@mail.net")], { records: [payment, { ...memberBuys, referredBy: OTHER }], verified: { [OTHER]: [] } });
        assert.equal((await pay(S(2), gone.deps)).result, "unavailable");
        gone.nothingPaid();
      });
      it("pays a referral outside the household as before; without any household Clerk isn't asked", async () => {
        const t = setup(EVENTS);
        assert.deepEqual(await pay(S(3), t.deps), { result: "paid", method });
        assert.deepEqual([t.written[0]!.referredSession, t.written[0]!.amount, t.written[0]!.offset], [S(3), 2000, undefined]);
        const none = setup([]);
        assert.deepEqual(await pay(S(2), none.deps), { result: "paid", method });
        assert.deepEqual(none.asked, []);
        const pending = setup([ev(S(1), "member@mail.net", { kind: "request", by: "payer" })]);
        assert.deepEqual(await pay(S(2), pending.deps), { result: "paid", method });
      });
      it("records a cashback already sent, also when Clerk is down and the household is known now", async () => {
        for (const known of [EVENTS, []]) {
          const t = setup(EVENTS, { known });
          t.fake.refunds.set(t.fake.pi(S(1)), [{ id: "re_SENTEARLIER1", amount: 2000, metadata: { kind: REWARD_REFUND_KIND, referred_session: S(2), offset: "0" }, status: "succeeded", created: T0 / 1000 - 60 }]);
          const d = { ...t.deps, verifiedEmails: async () => Promise.reject(new Error("timeout")) };
          assert.deepEqual(await pay(S(2), d), { result: "already-paid" });
          assert.deepEqual([t.written.length, t.written[0]!.method, t.written[0]!.amount, t.written[0]!.cashback?.refund], [1, "cashback", 2000, "re_SENTEARLIER1"]);
          assert.equal(t.credits.length, 0);
        }
      });
      it("records a credit already given", async () => {
        const before = setup([]);
        await assert.rejects(payRewardAsCredit("c", S(2), ADMIN, { ...before.deps, write: async () => Promise.reject(new Error("down")) }));
        const t = setup(EVENTS);
        assert.deepEqual(await pay(S(2), { ...t.deps, readCredit: async () => before.credits[0]! }), { result: "already-paid" });
        assert.deepEqual([t.written.length, t.written[0]!.method, t.written[0]!.amount, t.written[0]!.offset], [1, "credit", 2000, undefined]);
        assert.equal(t.credits.length, 0);
      });
      it("waits for a cashback Stripe is still processing", async () => {
        const t = setup(EVENTS);
        t.fake.refunds.set(t.fake.pi(S(1)), [{ id: "re_PENDING00001", amount: 2000, metadata: { kind: REWARD_REFUND_KIND, referred_session: S(2) }, status: "pending", created: T0 / 1000 }]);
        assert.deepEqual(await pay(S(2), t.deps), { result: "pending" });
        assert.equal(t.written.length, 0);
      });
      it("a reward already paid stays as it is", async () => {
        const t = setup(EVENTS);
        const rewards = ledger(EVENTS, [paidByHand(S(2))]).rows;
        assert.deepEqual(await pay(S(2), { ...t.deps, rewards }), { result: "already-paid" });
        t.nothingPaid();
      });
      it("doesn't set a household reward against what the referrer owes back", async () => {
        const refunded = rec(8, { email: "gone@mail.net", offering: "course-b", referredBy: PAYER, paidAt: "2026-12-02T00:00:00.000Z" });
        const records = [...RECORDS, { ...refunded, refund: refundOf(refunded) }];
        const events = [ev(S(1), "second@mail.net")];
        const t = setup(events, { records, verified: { [MEMBER]: ["second@mail.net"] } });
        const rewards = ledger(events, [paidByHand(S(8))], records).rows;
        assert.equal(rewards.find((r) => r.referredSession === S(2))!.amountMinor, 0);
        assert.deepEqual(await pay(S(2), { ...t.deps, rewards }), { result: "same-household" });
        t.nothingPaid();
      });
    });
  }

  describe("already sent by hand, confirmed by the owner", () => {
    const confirm = (s: string, d: Deps, sentMinor = 2000) => markRewardPaidManually("c", s, d, sentMinor);
    const clerkDown = async () => Promise.reject(new Error("timeout"));
    /** The usual by-hand record of this reward. */
    const byHandRecord = (session: string, over: Partial<ReferralPayout> = {}): ReferralPayout => ({ ...paidByHand(session), paidAt: new Date(T0).toISOString(), ...over });

    it("one household: recorded as usual, flagged; without the confirmation nothing is", async () => {
      // Known in the list already, and found only in Clerk.
      const listed = setup(EVENTS);
      const inClerk = setup([ev(S(1), "second@mail.net")], { verified: { [MEMBER]: ["second@mail.net"] } });
      for (const t of [listed, inClerk]) {
        assert.deepEqual(await markRewardPaidManually("c", S(2), t.deps), { result: "same-household" });
        t.nothingPaid();
        assert.deepEqual(await confirm(S(2), t.deps), { result: "paid", method: "manual" });
        assert.deepEqual(t.written, [byHandRecord(S(2), { household: "same" })]);
        assert.deepEqual([[...t.fake.refunds.values()].flat().length, t.credits.length], [0, 0]);
        // Confirmed twice: one record.
        assert.deepEqual(await confirm(S(2), t.deps), { result: "already-paid" });
        assert.equal(t.written.length, 1);
      }
    });
    it("Clerk didn't answer: recorded as unchecked, or as the check says once it answers", async () => {
      const t = setup([ev(S(1), "someone@mail.net")]);
      assert.deepEqual(await markRewardPaidManually("c", S(2), { ...t.deps, verifiedEmails: clerkDown }), { result: "household-unchecked" });
      t.nothingPaid();
      assert.deepEqual(await confirm(S(2), { ...t.deps, verifiedEmails: clerkDown }), { result: "paid", method: "manual" });
      assert.deepEqual(t.written, [byHandRecord(S(2), { household: "unchecked" })]);
      const back = setup([ev(S(1), "someone@mail.net")]);
      assert.deepEqual(await confirm(S(2), back.deps), { result: "paid", method: "manual" });
      assert.deepEqual(back.written, [byHandRecord(S(2))]);
    });
    it("a promoter whose account is gone and who never paid here: by hand only, once confirmed", async () => {
      const records = [payment, { ...memberBuys, referredBy: OTHER }];
      const t = setup([ev(S(1), "someone@mail.net")], { records, verified: { [OTHER]: [] } });
      const refused = await markRewardPaidManually("c", S(2), t.deps);
      assert.deepEqual([refused.result, refused.result === "unavailable" && refused.noAddress], ["unavailable", true]);
      assert.equal((await payRewardAsCashback("c", S(2), ADMIN, t.deps)).result, "unavailable");
      assert.equal((await payRewardAsCredit("c", S(2), ADMIN, t.deps)).result, "unavailable");
      t.nothingPaid();
      assert.deepEqual(await confirm(S(2), t.deps), { result: "paid", method: "manual" });
      assert.deepEqual(t.written, [byHandRecord(S(2), { referrer: OTHER, household: "unchecked" })]);
    });
    it("only the household check gives way: not the hold, a refund, or a payout already made or running", async () => {
      const held = setup(EVENTS);
      const inHold = { ...held.deps, nowMs: T0 - 15 * DAY, rewards: ledger(EVENTS, [], RECORDS, T0 - 15 * DAY).rows };
      assert.deepEqual(await confirm(S(2), inHold), { result: "not-due" });
      held.nothingPaid();
      const refunded = setup(EVENTS);
      refunded.fake.refunds.set(refunded.fake.pi(S(2)), [{ id: "re_REFUNDED0001", amount: 500, metadata: {}, status: "succeeded", created: T0 / 1000 }]);
      assert.deepEqual(await confirm(S(2), refunded.deps), { result: "not-due" });
      const known = setup(EVENTS, { records: [payment, { ...memberBuys, refund: refundOf(memberBuys) }] });
      assert.deepEqual(await confirm(S(2), known.deps), { result: "not-due" });
      const sent = setup(EVENTS);
      sent.fake.refunds.set(sent.fake.pi(S(1)), [{ id: "re_SENTEARLIER1", amount: 2000, metadata: { kind: REWARD_REFUND_KIND, referred_session: S(2), offset: "0" }, status: "succeeded", created: T0 / 1000 - 60 }]);
      assert.deepEqual(await confirm(S(2), sent.deps), { result: "already-paid" });
      assert.deepEqual(sent.written.map((p) => [p.method, p.household]), [["cashback", undefined]]);
      const pending = setup(EVENTS);
      pending.fake.refunds.set(pending.fake.pi(S(1)), [{ id: "re_PENDING00001", amount: 2000, metadata: { kind: REWARD_REFUND_KIND, referred_session: S(2) }, status: "pending", created: T0 / 1000 }]);
      assert.deepEqual(await confirm(S(2), pending.deps), { result: "pending" });
      const busy = setup(EVENTS);
      assert.equal((await confirm(S(2), { ...busy.deps, lock: async () => "busy" as const })).result, "unavailable");
      assert.deepEqual([refunded, known, pending, busy].map((t) => t.written.length), [0, 0, 0, 0]);
    });
    it("records the amount it had while due, less what the referrer owes back, and only if that is what was sent", async () => {
      const gone = rec(8, { email: "gone@mail.net", offering: "course-b", referredBy: PAYER, amount: 500, paidAt: "2026-12-02T00:00:00.000Z" });
      const records = [...RECORDS, { ...gone, refund: refundOf(gone) }];
      const owes = [{ ...paidByHand(S(8)), amount: 500 }];
      // While the household wasn't known, $5 of it went against the refunded referral.
      const before = ledger([], owes, records).row(S(2));
      assert.deepEqual([before.amountMinor, before.offsetMinor], [1500, 500]);
      const { rows, row } = ledger(EVENTS, owes, records);
      const byHand = rewardByHand(rows, row(S(2)), T0)!;
      assert.deepEqual([byHand.amountMinor, byHand.offsetMinor], [1500, 500]);
      const t = setup(EVENTS, { records });
      assert.deepEqual(await confirm(S(2), { ...t.deps, rewards: rows }, 2000), { result: "amount-changed" });
      t.nothingPaid();
      assert.deepEqual(await confirm(S(2), { ...t.deps, rewards: rows }, 1500), { result: "paid", method: "manual" });
      assert.deepEqual(t.written, [byHandRecord(S(2), { amount: 1500, offset: 500, household: "same" })]);
      // A due reward before it had taken that already: this one is whole.
      const later = { ...memberBuys, paidAt: new Date(T0 - 18 * DAY).toISOString() };
      const after = ledger(EVENTS, owes, [payment, later, strangerBuys, records[3]!]);
      assert.deepEqual([after.row(S(3)).offsetMinor, rewardByHand(after.rows, after.row(S(2)), T0)!.amountMinor], [500, 2000]);
    });
    it("a reward that is nothing after what the referrer owes back can't be confirmed", async () => {
      const gone = rec(8, { email: "gone@mail.net", offering: "course-b", referredBy: PAYER, paidAt: "2026-12-02T00:00:00.000Z" });
      const records = [...RECORDS, { ...gone, refund: refundOf(gone) }];
      for (const known of [EVENTS, []]) {
        const t = setup(EVENTS, { records });
        const rewards = ledger(known, [paidByHand(S(8))], records).rows;
        assert.equal(rewardByHand(rewards, rewards.find((r) => r.referredSession === S(2))!, T0)!.amountMinor, 0);
        assert.deepEqual(await confirm(S(2), { ...t.deps, rewards }), { result: "same-household" });
        t.nothingPaid();
      }
    });
    it("the record keeps its flag when read back; a wrong one, or on another method, is refused", () => {
      for (const household of ["same", "unchecked"] as const) {
        const p = byHandRecord(S(2), { household });
        assert.deepEqual(validateReferralPayout(yaml.parse(serializeReferralPayout(p))), p);
      }
      assert.throws(() => validateReferralPayout({ ...byHandRecord(S(2)), household: "maybe" }), /household/);
      assert.throws(() => validateReferralPayout({ ...byHandRecord(S(2)), method: "cashback", cashback: { stripeSession: S(1), refund: "re_ABCDEFGHIJKL" }, household: "same" }), /household is only/);
    });
    it("only an unpaid reward past its hold can be marked by hand", () => {
      assert.equal(rewardByHand(ledger(EVENTS, [], RECORDS, T0 - 15 * DAY).rows, ledger(EVENTS, [], RECORDS, T0 - 15 * DAY).row(S(2)), T0 - 15 * DAY), null);
      const paid = ledger(EVENTS, [paidByHand(S(2))]);
      assert.equal(rewardByHand(paid.rows, paid.row(S(2)), T0), null);
      const refunded = ledger([], [], [payment, { ...memberBuys, refund: refundOf(memberBuys) }]);
      assert.equal(rewardByHand(refunded.rows, refunded.row(S(2)), T0), null);
    });
  });
});

describe("what approving a request ends", () => {
  const request = { stripeSession: S(1), offering: "course-a", email: "member@mail.net" };
  const pending = [ev(S(1), "member@mail.net", { kind: "request", by: "payer" })];
  const ended = (events: HouseholdEvent[], payouts: ReferralPayout[] = [], records = RECORDS, nowMs = T0, req = request) =>
    rewardsEndedByApproval({ events, payments: records, rewards: ledger(events, payouts, records, nowMs).rows, request: req });
  it("an unpaid reward between the two, due or in its hold", () => {
    const want = [{ referrer: "payer@mail.net", buyer: "member@mail.net", offering: "course-b", earnedMinor: 2000, currency: "usd" }];
    assert.deepEqual(ended(pending), want);
    assert.deepEqual(ended(pending, [], RECORDS, T0 - 15 * DAY), want);
  });
  it("also between the new member and one approved before", () => {
    const kidPays = rec(5, { email: "kid@mail.net", userId: OTHER, offering: "course-c" });
    const memberFromKid = { ...memberBuys, referredBy: OTHER };
    const got = ended([...pending, ev(S(1), "kid@mail.net")], [], [payment, kidPays, memberFromKid]);
    assert.deepEqual(got.map((e) => [e.referrer, e.buyer]), [["kid@mail.net", "member@mail.net"]]);
  });
  it("nothing when it is paid, refunded, ended already, or between other people", () => {
    assert.deepEqual(ended(pending, [paidByHand(S(2))]), []);
    assert.deepEqual(ended(pending, [], [payment, { ...memberBuys, refund: refundOf(memberBuys) }, strangerBuys]), []);
    assert.deepEqual(ended([...pending, ev(S(1), "member@mail.net"), ev(S(1), "member@mail.net", { kind: "remove" })]), []);
    assert.deepEqual(ended(pending, [], RECORDS, T0, { ...request, email: "someone@mail.net" }), []);
  });
});
