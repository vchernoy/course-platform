import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCheckoutSessionParams, platformCheckoutMetadata } from "../lib/checkout";
import { validateEnrollmentRecord, type EnrollmentRecord, type RefundRecord } from "../lib/enrollment-records";
import { REF_CODE_RE, referralCode, referralCredit, referralReport, referralSecret, verifyReferralCode } from "../lib/referrals";
import { validateOfferingContent } from "../lib/offerings";

const SECRET = "own:test-secret";
const ANNA = "user_annaAAAAAAAAAA";
const BOB = "user_bobBBBBBBBBBBB";

describe("referral links (#24)", () => {
  it("codes name one user, are checkable by shape, and can't be forged", () => {
    const code = referralCode(SECRET, ANNA)!;
    assert.match(code, REF_CODE_RE);
    assert.equal(verifyReferralCode(SECRET, code), ANNA);
    assert.equal(verifyReferralCode("own:other", code), null);
    assert.equal(verifyReferralCode(SECRET, `${BOB}.${code.split(".")[1]}`), null);
    assert.equal(verifyReferralCode(null, code), null);
    assert.equal(referralCode(SECRET, "not-a-user"), null);
    assert.equal(referralSecret({}), null);
    assert.equal(referralSecret({ REFERRAL_SECRET: "x", CLERK_SECRET_KEY: "y" }), "own:x");
  });

  it("no credit for yourself (account or email) or for someone who was a student before", () => {
    const base = { referrerUserId: ANNA, referrerEmail: "anna@mail.net", buyerUserId: BOB, buyerEmail: "bob@mail.net", buyerWasStudent: false };
    assert.equal(referralCredit(base), ANNA);
    assert.equal(referralCredit({ ...base, buyerUserId: ANNA }), null);
    assert.equal(referralCredit({ ...base, buyerEmail: "Anna@mail.net" }), null);
    assert.equal(referralCredit({ ...base, buyerWasStudent: true }), null);
    assert.equal(referralCredit({ ...base, referrerUserId: null }), null);
  });

  it("no credit for another spelling of the referrer's own mailbox (+tag, Gmail dots)", () => {
    const gmail = { referrerUserId: ANNA, referrerEmail: "test.referrer.0@gmail.com", buyerUserId: BOB, buyerWasStudent: false };
    for (const buyerEmail of ["test.referrer.0+course@gmail.com", "testreferrer0@gmail.com", "Test.Referrer.0+x@googlemail.com"]) {
      assert.equal(referralCredit({ ...gmail, buyerEmail }), null, buyerEmail);
    }
    const other = { ...gmail, referrerEmail: "anna@example.com" };
    assert.equal(referralCredit({ ...other, buyerEmail: "Anna+promo@example.com" }), null);
    // Dots count outside Gmail, and other people still give credit.
    assert.equal(referralCredit({ ...other, buyerEmail: "an.na@example.com" }), ANNA);
    assert.equal(referralCredit({ ...gmail, buyerEmail: "test.referrer.0@example.com" }), ANNA);
    assert.equal(referralCredit({ ...gmail, buyerEmail: "test.referrer.1@gmail.com" }), ANNA);
  });

  it("checks every address of the referrer's and the buyer's, not only the primary ones", () => {
    const base = { referrerUserId: ANNA, referrerEmail: "anna@example.com", referrerEmails: ["anna@example.com", "test.referrer.0@gmail.com"], buyerUserId: BOB, buyerWasStudent: false };
    // A second address of the referrer's (or a primary switched away) buys from another account.
    assert.equal(referralCredit({ ...base, buyerEmail: "test.referrer.0+buy@gmail.com" }), null);
    assert.equal(referralCredit({ ...base, referrerEmail: null, buyerEmail: "testreferrer0@gmail.com" }), null);
    // The buyer checks out with one address, but has the referrer's on the account too.
    assert.equal(referralCredit({ ...base, buyerEmail: "bob@example.com", buyerEmails: ["bob@example.com", "anna+b@example.com"] }), null);
    assert.equal(referralCredit({ ...base, buyerEmail: "bob@example.com", buyerEmails: ["bob@example.com", "bob2@example.com"] }), ANNA);
  });

  it("the referrer goes through Stripe metadata into the record", () => {
    const offering = validateOfferingContent({
      title: "Spring",
      format: "course",
      visibility: "public",
      enrollment: { status: "open", amount: 480 },
      modules: [{ slug: "m1", title: "M1", lessons: [{ slug: "l1", title: "L1" }] }],
    });
    const params = buildCheckoutSessionParams({ offeringSlug: "spring", offering, customer: "acme", userId: BOB, email: "bob@mail.net", origin: "https://x.example", referredBy: ANNA });
    assert.equal((params.metadata as Record<string, string>).referred_by, ANNA);
    assert.equal(platformCheckoutMetadata({ metadata: params.metadata as Record<string, string> })!.referredBy, ANNA);
    assert.equal(platformCheckoutMetadata({ metadata: { ...(params.metadata as Record<string, string>), referred_by: "x" } })!.referredBy, undefined);
    const rec = validateEnrollmentRecord({ email: "bob@mail.net", offering: "spring", paidAt: "2027-01-01T00:00:00Z", stripeSession: "cs_test_aaaaaaaaaaaa", source: "stripe", referredBy: ANNA });
    assert.equal(rec.referredBy, ANNA);
    assert.throws(() => validateEnrollmentRecord({ ...rec, referredBy: "anna@mail.net" }), /referredBy/);
  });

  it("the report counts paid, refunded and settled (past the refund window) per referrer and course", () => {
    const rec = (n: number, paidAt: string, extra: Partial<EnrollmentRecord> = {}): EnrollmentRecord & { refund?: RefundRecord } => ({
      email: `b${n}@mail.net`, offering: "spring", paidAt, stripeSession: `cs_test_${"a".repeat(10)}${n}`, source: "stripe", amount: 24000, currency: "usd", referredBy: ANNA, ...extra,
    });
    const now = Date.parse("2027-02-01T00:00:00Z");
    const rows = referralReport([
      rec(1, "2027-01-01T00:00:00Z"),
      rec(2, "2027-01-30T00:00:00Z"),
      { ...rec(3, "2027-01-02T00:00:00Z"), refund: { stripeSession: "cs_test_x", offering: "spring", refundedAt: "2027-01-03T00:00:00Z", amount: 24000, source: "stripe" } },
      rec(4, "2027-01-01T00:00:00Z", { referredBy: undefined }),
    ], now);
    assert.deepEqual(rows, [{ referrer: ANNA, offering: "spring", paid: 2, refunded: 1, amountMinor: { usd: 48000 }, settled: 1, settledAmountMinor: { usd: 24000 } }]);
  });
});
