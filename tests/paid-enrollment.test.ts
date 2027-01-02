/**
 * #21: platform Stripe checkout, webhook → enrollment records → access. No network: Stripe and
 * GitHub are replaced by plain objects and a fake fetch.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type Stripe from "stripe";
import yaml from "yaml";
import { EnrollmentSection } from "../components/offering/EnrollmentSection";
import { buildCheckoutSessionParams, CHECKOUT_EXPIRES_SECONDS, handleStripeEvent, platformCheckoutMetadata, recentPaymentFor, REPEAT_PAYMENT_WINDOW_SECONDS } from "../lib/checkout";
import { addDuration, parseDuration } from "../lib/dates";
import {
  enrollmentRecordPath,
  loadAllEnrollmentRecords,
  loadEnrollmentRecords,
  refundRecordPath,
  validateRefundRecord,
  type RefundRecord,
  serializeEnrollmentRecord,
  validateEnrollmentRecord,
  type EnrollmentRecord,
} from "../lib/enrollment-records";
import { enrollmentsWritable, recordDispute, writeEnrollmentRecord, writeRefundRecord } from "../lib/enrollment-writer";
import { customerOfOffering } from "../lib/content-roots";
import { loadOffering, validateOfferingContent } from "../lib/offerings";
import { GRANT_TTL_SECONDS, grantExpiresAt, grantRevoked, signGrant, verifyGrant } from "../lib/paid-access-grant";
import type { ZoomPayments } from "../lib/zoom";
import { enrollmentsSource, validateSourcesContent } from "../lib/sources";
import { emailAccessUntil, emailHasOfferingAccess, studentAllowsOffering } from "../lib/students";
import { withPrivateRepo } from "./fake-private-repo";

const SESSION = "cs_test_a1B2c3D4e5F6g7H8i9J0";
const modules = "modules:\n  - slug: m\n    title: M\n    lessons:\n      - slug: l\n        title: L\n";
const offeringYaml = (extra = "") => `title: Spring 2027\nformat: course\nvisibility: public\n${modules}${extra}`;

function write(file: string, body: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, "utf8");
}

describe("durations", () => {
  it("parses lengths and adds them to dates", () => {
    assert.deepEqual(parseDuration("3 months"), { count: 3, unit: "month" });
    assert.deepEqual(parseDuration(" 1 Year "), { count: 1, unit: "year" });
    assert.equal(parseDuration("0 days"), null);
    assert.equal(parseDuration("three months"), null);
    assert.equal(addDuration("2027-03-01", parseDuration("3 months")!), "2027-06-01");
    assert.equal(addDuration("2027-01-31", parseDuration("1 month")!), "2027-02-28");
    assert.equal(addDuration("2028-01-31", parseDuration("1 month")!), "2028-02-29");
    assert.equal(addDuration("2027-12-30", parseDuration("2 weeks")!), "2028-01-13");
    assert.equal(addDuration("2028-02-29", parseDuration("1 year")!), "2029-02-28");
  });
});

describe("offering.yaml enrollment.amount and access", () => {
  const parse = (extra: string) => validateOfferingContent(yaml.parse(offeringYaml(extra)));
  it("accepts a platform-checkout price and an access length", () => {
    const o = parse("enrollment:\n  status: open\n  amount: 480\naccess:\n  course: 3 months\n");
    assert.equal(o.enrollment?.amount, 480);
    assert.equal(o.enrollment?.price, "$480");
    assert.deepEqual(o.access, { course: { count: 3, unit: "month" } });
    assert.equal(parse("enrollment:\n  status: open\n  amount: 99.5\n").enrollment?.price, "$99.50");
    assert.equal(parse('enrollment:\n  status: open\n  amount: 480\n  price: "$480 (early bird)"\n').enrollment?.price, "$480 (early bird)");
  });
  it("rejects bad prices, both checkout kinds at once, and bad lengths", () => {
    for (const [extra, re] of [
      ["enrollment:\n  status: open\n  amount: 0\n", /more than 0/],
      ["enrollment:\n  status: open\n  amount: 10.555\n", /2 decimals/],
      ["enrollment:\n  status: open\n  amount: 10\n  currency: jpy\n", /currency must be one of/],
      ["enrollment:\n  status: open\n  amount: 10\n  paymentUrl: https://buy.stripe.com/x\n", /not both/],
      ["enrollment:\n  status: open\n", /amount or enrollment.paymentUrl is required/],
      ["access:\n  course: soon\n", /access.course/],
    ] as const) {
      assert.throws(() => parse(extra), re, extra);
    }
  });
});

describe("sources.yaml enrollments target", () => {
  const cfg = (sources: string) => validateSourcesContent(yaml.parse(`customers:\n  - id: acme\n    sources:\n${sources}`));
  it("accepts one target per customer, with a write token name for GitHub", () => {
    const c = cfg("      - repo: acme/users\n        tokenEnv: GITHUB_TOKEN_ACME\n        enrollments:\n          tokenEnv: GITHUB_TOKEN_ENROLLMENTS_ACME\n");
    assert.deepEqual(c.customers[0]!.sources[0], {
      id: "acme-users",
      type: "github",
      repo: "acme/users",
      tokenEnv: "GITHUB_TOKEN_ACME",
      enrollments: { tokenEnv: "GITHUB_TOKEN_ENROLLMENTS_ACME" },
    });
    assert.deepEqual(cfg("      - dir: fixtures/users\n        enrollments: true\n").customers[0]!.sources[0], {
      id: "users",
      type: "dir",
      dir: "fixtures/users",
      enrollments: {},
    });
  });
  it("rejects this repository, two targets, and a GitHub target without a token name", () => {
    assert.throws(() => cfg("      - self: true\n        enrollments: true\n"), /not to this repository/);
    assert.throws(() => cfg("      - dir: a\n        enrollments: true\n      - dir: b\n        enrollments: true\n"), /only one source/);
    assert.throws(() => cfg("      - repo: acme/users\n        enrollments: true\n"), /tokenEnv/);
    assert.throws(() => cfg("      - repo: acme/users\n        enrollments:\n          tokenEnv: ghp_abc\n"), /variable NAME/);
  });
});

describe("enrollment records", () => {
  const record: EnrollmentRecord = {
    email: "buyer@example.com",
    offering: "spring-2027",
    until: "2027-06-01",
    userId: "user_123",
    paidAt: "2027-03-01T10:00:00.000Z",
    amount: 48000,
    currency: "usd",
    stripeSession: SESSION,
    source: "stripe",
  };
  it("round-trips through YAML and lives under config/enrollments/<month>/<session>.yaml", () => {
    assert.equal(enrollmentRecordPath(record), `config/enrollments/2027-03/${SESSION}.yaml`);
    assert.deepEqual(validateEnrollmentRecord(yaml.parse(serializeEnrollmentRecord(record))), record);
  });
  it("rejects malformed records and unsafe session ids", () => {
    assert.throws(() => validateEnrollmentRecord({ ...record, email: "nope" }), /email/);
    assert.throws(() => validateEnrollmentRecord({ ...record, offering: "../x" }), /offering/);
    assert.throws(() => validateEnrollmentRecord({ ...record, until: "2027-02-30" }), /until/);
    assert.throws(() => validateEnrollmentRecord({ ...record, source: "manual" }), /source/);
    assert.throws(() => enrollmentRecordPath({ ...record, stripeSession: "cs_test_../../x" }), /session id/);
  });
});

describe("checkout session and webhook", () => {
  const offering = validateOfferingContent(
    yaml.parse(offeringYaml("enrollment:\n  status: open\n  amount: 480\naccess:\n  course: 3 months\n"))
  );
  const params = buildCheckoutSessionParams({
    offeringSlug: "spring-2027",
    offering,
    customer: "acme",
    userId: "user_123",
    email: "buyer@example.com",
    origin: "https://course-platform.example",
    nowSeconds: 1_800_000_000,
  });

  it("sells the offering to the signed-in user, with server-side metadata", () => {
    assert.equal(params.mode, "payment");
    assert.equal(params.line_items?.[0]?.price_data?.unit_amount, 48000);
    assert.equal(params.line_items?.[0]?.price_data?.currency, "usd");
    assert.equal(params.customer_email, "buyer@example.com");
    assert.equal(params.client_reference_id, "user_123");
    assert.deepEqual(params.metadata, {
      source: "course-platform",
      offering: "spring-2027",
      customer: "acme",
      user_id: "user_123",
      email: "buyer@example.com",
      access_course: "3 month",
      title: offering.title,
    });
    assert.deepEqual(params.payment_intent_data?.metadata, params.metadata);
    // Payable for 1 hour only, so a payment always leaves most of the 6-hour grant window.
    assert.equal(params.expires_at, 1_800_000_000 + CHECKOUT_EXPIRES_SECONDS);
    assert.ok(GRANT_TTL_SECONDS - CHECKOUT_EXPIRES_SECONDS >= 5 * 60 * 60);
    assert.equal(params.success_url, "https://course-platform.example/p/spring-2027/checkout/return?session_id={CHECKOUT_SESSION_ID}");
    assert.throws(() =>
      buildCheckoutSessionParams({
        offeringSlug: "x",
        offering: { ...offering, enrollment: { status: "closed" } },
        customer: "acme",
        userId: "u",
        email: "e@example.com",
        origin: "https://x",
      })
    );
  });

  const event = (type: string, session: Partial<Stripe.Checkout.Session>): Stripe.Event =>
    ({
      id: "evt_1",
      type,
      created: Date.parse("2027-03-01T10:00:00Z") / 1000,
      data: {
        object: {
          id: SESSION,
          payment_status: "paid",
          metadata: params.metadata,
          amount_total: 48000,
          currency: "usd",
          customer_details: { name: "Pat Buyer" },
          ...session,
        },
      },
    }) as unknown as Stripe.Event;

  function deps(owner: string | null = "acme") {
    const written: { customer: string; record: EnrollmentRecord }[] = [];
    return {
      written,
      loadOffering: () => offering,
      customerOfOffering: () => owner,
      writeRecord: async (customer: string, record: EnrollmentRecord) => {
        const dup = written.some((w) => w.record.stripeSession === record.stripeSession);
        written.push({ customer, record });
        return dup ? ("exists" as const) : ("created" as const);
      },
    };
  }

  it("runs the after-record step (Kit) once for a new record, and its failure never undoes the payment", async () => {
    const d = deps();
    const seen: string[] = [];
    const withHook = { ...d, afterRecorded: async (_c: string, r: EnrollmentRecord) => { seen.push(r.email); throw new Error("Kit down"); } };
    assert.equal((await handleStripeEvent(event("checkout.session.completed", {}), withHook)).result, "recorded");
    assert.equal((await handleStripeEvent(event("checkout.session.completed", {}), withHook)).result, "already-recorded");
    assert.deepEqual(seen, ["buyer@example.com"]);
  });

  it("records a paid checkout with the login email and the access end date", async () => {
    const d = deps();
    const out = await handleStripeEvent(event("checkout.session.completed", {}), d);
    assert.equal(out.result, "recorded");
    assert.deepEqual(d.written[0], {
      customer: "acme",
      record: {
        email: "buyer@example.com",
        offering: "spring-2027",
        paidAt: "2027-03-01T10:00:00.000Z",
        stripeSession: SESSION,
        source: "stripe",
        userId: "user_123",
        until: "2027-06-01",
        name: "Pat Buyer",
        amount: 48000,
        currency: "usd",
      },
    });
    // A Stripe retry is harmless; the async-payment success is recorded the same way.
    assert.equal((await handleStripeEvent(event("checkout.session.async_payment_succeeded", {}), d)).result, "already-recorded");
  });

  it("uses the access length sold with the checkout, even if offering.yaml changed since", async () => {
    const changed = { ...offering, access: { course: { count: 1, unit: "month" as const } } };
    const d = { ...deps(), loadOffering: () => changed };
    await handleStripeEvent(event("checkout.session.completed", {}), d);
    assert.equal(d.written[0]!.record.until, "2027-06-01");
    // Sold without an end date: stays unlimited even if a length was added later.
    const d2 = { ...deps(), loadOffering: () => changed };
    await handleStripeEvent(event("checkout.session.completed", { metadata: { ...params.metadata, access_course: "unlimited" } }), d2);
    assert.equal(d2.written[0]!.record.until, undefined);
    await assert.rejects(
      handleStripeEvent(event("checkout.session.completed", { metadata: { ...params.metadata, access_course: "forever" } }), deps()),
      /unreadable access length/
    );
  });

  it("records a payment while the course can't be read, and needs the course only for the length of an old checkout (#493)", async () => {
    const broken = () => { throw new Error("offering.yaml: unknown key"); };
    const d = { ...deps(), loadOffering: broken, titles: [] as (string | undefined)[], afterRecorded: async (_c: string, _r: EnrollmentRecord, title?: string) => { d.titles.push(title); } };
    assert.equal((await handleStripeEvent(event("checkout.session.completed", {}), d)).result, "recorded");
    assert.equal(d.written[0]!.record.until, "2027-06-01");
    assert.deepEqual(d.titles, [offering.title]);

    const { access_course: _length, title: _title, ...old } = params.metadata as Record<string, string>;
    await assert.rejects(handleStripeEvent(event("checkout.session.completed", { metadata: old }), d), /unknown key/);
    assert.equal(d.written.length, 1);
    const readable = deps();
    await handleStripeEvent(event("checkout.session.completed", { metadata: old }), readable);
    assert.equal(readable.written[0]!.record.until, "2027-06-01");
  });

  it("cuts a very long title to what Stripe takes", () => {
    const title = (text: string) => buildCheckoutSessionParams({ offeringSlug: "x", offering: { ...offering, title: text }, customer: "acme", userId: "u", email: "e@example.com", origin: "https://x" }).metadata!.title;
    assert.equal(title("a".repeat(600)), "a".repeat(500));
    assert.equal(title("a".repeat(499) + "😀"), "a".repeat(499));
  });

  it("ignores other events, other integrations' checkouts and unpaid sessions", async () => {
    const d = deps();
    assert.equal((await handleStripeEvent(event("payment_intent.succeeded", {}), d)).result, "ignored");
    assert.equal((await handleStripeEvent(event("checkout.session.completed", { metadata: {} }), d)).result, "ignored");
    assert.equal(
      (await handleStripeEvent(event("checkout.session.completed", { metadata: { ...params.metadata, source: "xl" } }), d)).result,
      "ignored"
    );
    assert.equal((await handleStripeEvent(event("checkout.session.completed", { payment_status: "unpaid" }), d)).result, "ignored");
    assert.equal(d.written.length, 0);
    assert.equal(platformCheckoutMetadata({ metadata: { source: "course-platform" } }), null);
  });

  it("runs the paid step on every delivery, and its failure makes Stripe retry", async () => {
    const seen: string[] = [];
    let fail = true;
    const base = deps("acme");
    const d = { ...base, afterPaid: async (_c: string, r: EnrollmentRecord) => {
      seen.push(r.stripeSession);
      if (fail) throw new Error("Clerk down");
    } };
    await assert.rejects(handleStripeEvent(event("checkout.session.completed", {}), d), /Clerk down/);
    fail = false;
    await handleStripeEvent(event("checkout.session.completed", {}), d);
    assert.equal(seen.length, 2);
  });

  it("fails loudly (so Stripe retries) when the offering's customer does not match", async () => {
    await assert.rejects(handleStripeEvent(event("checkout.session.completed", {}), deps("other")), /belongs to other/);
    await assert.rejects(handleStripeEvent(event("checkout.session.completed", {}), deps(null)), /no customer/);
  });
});

describe("refunds (charge.refunded)", () => {
  const offering = validateOfferingContent(yaml.parse(offeringYaml("enrollment:\n  status: open\n  amount: 480\n")));
  const params = buildCheckoutSessionParams({
    offeringSlug: "spring-2027",
    offering,
    customer: "acme",
    userId: "user_123",
    email: "buyer@example.com",
    origin: "https://course-platform.example",
  });
  const refundEvent = (charge: Partial<Stripe.Charge>): Stripe.Event =>
    ({
      id: "evt_r",
      type: "charge.refunded",
      created: Date.parse("2027-03-10T12:00:00Z") / 1000,
      data: { object: { id: "ch_1", amount: 48000, amount_refunded: 48000, refunded: true, currency: "usd", payment_intent: "pi_1", ...charge } },
    }) as unknown as Stripe.Event;

  function deps(opts: { session?: Pick<Stripe.Checkout.Session, "id" | "metadata"> | null; owner?: string | null } = {}) {
    const refunds: { customer: string; refund: RefundRecord }[] = [];
    const lookups: string[] = [];
    return {
      refunds,
      lookups,
      loadOffering: () => offering,
      customerOfOffering: () => (opts.owner === undefined ? "acme" : opts.owner),
      writeRecord: async () => "created" as const,
      findCheckoutSession: async (pi: string) => {
        lookups.push(pi);
        return opts.session === undefined ? { id: SESSION, metadata: (params.metadata ?? {}) as Stripe.Metadata } : opts.session;
      },
      writeRefund: async (customer: string, refund: RefundRecord) => {
        const dup = refunds.some((r) => r.refund.stripeSession === refund.stripeSession);
        refunds.push({ customer, refund });
        return dup ? ("exists" as const) : ("created" as const);
      },
    };
  }

  it("records a full refund of our checkout, once", async () => {
    const d = deps();
    const out = await handleStripeEvent(refundEvent({}), d);
    assert.deepEqual(out, { result: "refunded", customer: "acme", offering: "spring-2027", session: SESSION });
    assert.deepEqual(d.lookups, ["pi_1"]);
    assert.deepEqual(d.refunds[0], {
      customer: "acme",
      refund: { stripeSession: SESSION, offering: "spring-2027", refundedAt: "2027-03-10T12:00:00.000Z", amount: 48000, currency: "usd", source: "stripe" },
    });
    assert.equal((await handleStripeEvent(refundEvent({}), d)).result, "already-refunded");
    assert.equal(refundRecordPath(d.refunds[0]!.refund), `config/refunds/2027-03/${SESSION}.yaml`);
  });

  it("runs the after-refund step on every delivery, and its failure makes Stripe retry", async () => {
    const calls: string[] = [];
    let fail = true;
    const d = { ...deps(), afterRefunded: async (customer: string, refund: RefundRecord, buyer: { email: string; userId: string; stripeSession: string }) => {
      calls.push(`${customer} ${refund.offering} ${buyer.email} ${buyer.userId} ${buyer.stripeSession}`);
      if (fail) throw new Error("Zoom down");
    } };
    await assert.rejects(handleStripeEvent(refundEvent({}), d), /Zoom down/);
    fail = false;
    assert.equal((await handleStripeEvent(refundEvent({}), d)).result, "already-refunded");
    assert.deepEqual(calls, [`acme spring-2027 buyer@example.com user_123 ${SESSION}`, `acme spring-2027 buyer@example.com user_123 ${SESSION}`]);
  });

  it("keeps access when referral cashbacks add up to the whole charge, not after a refund by hand", async () => {
    const cash = (created: number) => ({ amount: 100, created, status: "succeeded" as const, metadata: { kind: "referral_reward" } });
    const d = { ...deps(), listRefunds: async () => [{ amount: 47900, created: 1, status: "succeeded" as const, metadata: {} }, cash(2)] };
    assert.deepEqual(await handleStripeEvent(refundEvent({}), d), { result: "ignored", reason: "referral cashback" });
    const byHand = { ...deps(), listRefunds: async () => [cash(1), { amount: 47900, created: 2, status: "succeeded" as const, metadata: {} }] };
    assert.equal((await handleStripeEvent(refundEvent({}), byHand)).result, "refunded");
    // The minimal checkout key can't list refunds: the refund still revokes access, as before.
    const noRead = { ...deps(), listRefunds: async () => Promise.reject(new Error("permission")) };
    assert.equal((await handleStripeEvent(refundEvent({}), noRead)).result, "refunded");
  });

  it("keeps access on a partial refund and ignores payments that aren't our checkouts", async () => {
    const d = deps();
    assert.deepEqual(await handleStripeEvent(refundEvent({ refunded: false, amount_refunded: 10000 }), d), { result: "ignored", reason: "partial refund" });
    assert.equal(d.lookups.length, 0);
    assert.equal((await handleStripeEvent(refundEvent({}), deps({ session: null }))).result, "ignored");
    assert.equal((await handleStripeEvent(refundEvent({}), deps({ session: { id: SESSION, metadata: { source: "other-app" } } }))).result, "ignored");
    assert.equal((await handleStripeEvent(refundEvent({ payment_intent: null }), deps())).result, "ignored");
  });

  it("refuses a refund whose offering belongs to another customer (so it is never written there)", async () => {
    const d = deps({ owner: "other" });
    await assert.rejects(handleStripeEvent(refundEvent({}), d), /belongs to other/);
    assert.equal(d.refunds.length, 0);
  });

  it("validates refund records", () => {
    assert.throws(() => validateRefundRecord({ stripeSession: "x", offering: "a", refundedAt: "2027-01-01T00:00:00Z", source: "stripe" }), /stripeSession/);
    assert.throws(() => validateRefundRecord({ stripeSession: SESSION, offering: "a", refundedAt: "soon", source: "stripe" }), /refundedAt/);
    assert.equal(validateRefundRecord({ stripeSession: SESSION, offering: "a", refundedAt: "2027-01-01T00:00:00Z", source: "stripe" }).offering, "a");
  });
});

describe("post-payment grant cookie", () => {
  const secret = "whsec_test";
  const now = 1_800_000_000;
  const S = "cs_test_a1B2c3D4e5F6";
  const value = signGrant(secret, "spring-2027", "user_123", grantExpiresAt(now), S);
  const ok = (v: string | undefined, at: number, offering = "spring-2027", user = "user_123", key = secret) => verifyGrant(key, offering, user, v, at) !== null;
  it("is valid only for the same offering, user and secret, until it expires; names its checkout", () => {
    assert.deepEqual(verifyGrant(secret, "spring-2027", "user_123", value, now + 60), { session: S, expires: grantExpiresAt(now) });
    assert.equal(ok(value, now, "spring-2027", "user_999"), false);
    assert.equal(ok(value, now, "other-2027"), false);
    assert.equal(ok(value, now, "spring-2027", "user_123", "whsec_other"), false);
    assert.equal(ok(value, now + GRANT_TTL_SECONDS), false);
    assert.equal(ok(undefined, now), false);
    assert.throws(() => signGrant(secret, "spring-2027", "user_123", grantExpiresAt(now), "bad.id"), /unexpected checkout id/);
  });
  it("rejects tampering, including a pushed-out expiry, another checkout, and the old format", () => {
    const [who, exp, session, sig] = value.split(".");
    assert.equal(ok(`${who}.${Number(exp) + 3600}.${session}.${sig}`, now), false);
    assert.equal(ok(`${who}.${exp}.${session}.${sig!.slice(0, -2)}xx`, now), false);
    assert.equal(ok(`${who}.${exp}.cs_test_other000000.${sig}`, now), false);
    assert.equal(ok(`${who}.${exp}.${sig}`, now), false);
    // A validly signed grant that claims to last longer than the TTL is refused too.
    const far = signGrant(secret, "spring-2027", "user_123", grantExpiresAt(now + 10 * GRANT_TTL_SECONDS), S);
    assert.equal(ok(far, now), false);
  });
  it("is bounded by the checkout's creation time, however late the return URL is reopened", () => {
    const checkoutCreated = now - 2 * 60 * 60;
    assert.equal(grantExpiresAt(checkoutCreated), checkoutCreated + GRANT_TTL_SECONDS);
    // Reopened 2 hours after the checkout: the grant lasts 4 more hours, not 6.
    const late = signGrant(secret, "spring-2027", "user_123", grantExpiresAt(checkoutCreated), S);
    assert.equal(ok(late, now + 4 * 60 * 60 - 1), true);
    assert.equal(ok(late, now + 4 * 60 * 60), false);
    // A checkout older than the window yields an already-expired grant.
    assert.ok(grantExpiresAt(now - GRANT_TTL_SECONDS - 1) <= now);
  });
  it("a refund of its checkout, or an owner's Close access after it, ends it at once", () => {
    const grant = { session: S, expires: grantExpiresAt(now) };
    const iso = (s: number) => new Date(s * 1000).toISOString();
    const live = (over: Partial<ZoomPayments> = {}): ZoomPayments => ({ paid: [S], refunded: [], paidAt: { [S]: iso(now) }, ...over });
    assert.equal(grantRevoked(grant, live(), false), false);
    assert.equal(grantRevoked(grant, live({ refunded: [S], refundedAt: iso(now + 60) }), false), true);
    // Another checkout's refund doesn't touch this one.
    assert.equal(grantRevoked(grant, live({ refunded: ["cs_test_other000000"] }), false), false);
    // A deployed refund record (the live state missed it).
    assert.equal(grantRevoked(grant, live(), true), true);
    // Closed after the checkout: ended. Closed before it (they bought again): stands.
    assert.equal(grantRevoked(grant, live({ closedAt: iso(now + 60) }), false), true);
    assert.equal(grantRevoked(grant, live({ closedAt: iso(now - 60) }), false), false);
    // No paidAt for it (state written before): the checkout time is taken from the grant.
    assert.equal(grantRevoked(grant, { paid: [], refunded: [], closedAt: iso(now + 60) }, false), true);
    assert.equal(grantRevoked(grant, { paid: [], refunded: [], closedAt: iso(now - 60) }, false), false);
  });
});

describe("enrollment records give access (folder sources)", () => {
  let tmp: string;
  const origCwd = process.cwd();
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "paid-")));
    process.chdir(tmp);
    write(
      path.join(tmp, "config/sources.yaml"),
      "customers:\n  - id: acme\n    sources:\n      - dir: acme-content\n      - dir: acme-users\n        enrollments: true\n  - id: other\n    sources:\n      - dir: other-users\n"
    );
    write(path.join(tmp, "acme-content/content/offerings/spring-2027/offering.yaml"), offeringYaml("enrollment:\n  status: open\n  amount: 480\naccess:\n  course: 3 months\n"));
    write(path.join(tmp, "acme-content/content/offerings/spring-2027/m/l.mdx"), "Hi\n");
    write(path.join(tmp, "acme-users/config/students.yaml"), "students:\n  - email: helper@example.com\n    offerings: [spring-2027]\n");
    write(path.join(tmp, "other-users/config/students.yaml"), "students:\n  - email: someone@example.com\n    offerings: [spring-2027]\n");
  });
  afterEach(() => {
    process.chdir(origCwd);
    globalThis.fetch = origFetch;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const record = (over: Partial<EnrollmentRecord> = {}): EnrollmentRecord => ({
    email: "Buyer@Example.com",
    offering: "spring-2027",
    until: "2027-06-01",
    paidAt: "2027-03-01T10:00:00.000Z",
    stripeSession: SESSION,
    source: "stripe",
    ...over,
  });

  it("writes once, then the buyer has access until the end date", async () => {
    assert.equal(enrollmentsSource("acme")?.id, "acme-users");
    assert.equal(enrollmentsWritable("acme", {}), true);
    assert.equal(enrollmentsWritable("other", {}), false);
    assert.equal(emailHasOfferingAccess("buyer@example.com", "spring-2027"), false);
    assert.equal(await writeEnrollmentRecord("acme", record()), "created");
    assert.equal(await writeEnrollmentRecord("acme", record({ until: "2099-01-01" })), "exists");
    assert.ok(fs.existsSync(path.join(tmp, `acme-users/config/enrollments/2027-03/${SESSION}.yaml`)));
    assert.equal(emailHasOfferingAccess("buyer@example.com", "spring-2027"), true);
    assert.equal(emailAccessUntil("buyer@example.com", "spring-2027"), "2027-06-01");
    assert.equal(emailHasOfferingAccess("helper@example.com", "spring-2027"), true);
    // Another customer's students never get access to acme's offering.
    assert.equal(emailHasOfferingAccess("someone@example.com", "spring-2027"), false);
  });

  it("an extension in students.yaml beats the paid end date; a bad record file is skipped", async () => {
    await writeEnrollmentRecord("acme", record());
    write(
      path.join(tmp, "acme-users/config/students.yaml"),
      "students:\n  - email: buyer@example.com\n    offerings:\n      - offering: spring-2027\n        until: 2027-09-01\n"
    );
    write(path.join(tmp, "acme-users/config/enrollments/2027-03/broken.yaml"), "email: [oops\n");
    assert.equal(emailAccessUntil("buyer@example.com", "spring-2027"), "2027-09-01");
    assert.equal(loadEnrollmentRecords("acme").length, 1);
  });

  it("a checkout recorded in two files (a copy in another folder) counts once", async () => {
    await writeEnrollmentRecord("acme", record());
    fs.copyFileSync(path.join(tmp, `acme-users/config/enrollments/2027-03/${SESSION}.yaml`), path.join(tmp, `acme-users/config/enrollments/${SESSION}.yaml`));
    const errors: string[] = [];
    const origError = console.error;
    console.error = (m: string) => void errors.push(m);
    try {
      assert.equal(loadAllEnrollmentRecords("acme").length, 1);
    } finally {
      console.error = origError;
    }
    assert.ok(errors.some((m) => m.includes("recorded more than once")));
  });

  it("never writes through a symlink into another source", async () => {
    // acme's enrollments folder is a symlink to the other customer's folder.
    fs.mkdirSync(path.join(tmp, "other-users/config/enrollments"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "acme-users/config"), { recursive: true });
    fs.symlinkSync(path.join(tmp, "other-users/config/enrollments"), path.join(tmp, "acme-users/config/enrollments"));
    await assert.rejects(writeEnrollmentRecord("acme", record()), /not a plain directory/);
    assert.deepEqual(fs.readdirSync(path.join(tmp, "other-users/config/enrollments")), []);
    // Same for a symlinked month folder, and for a symlink at the file name itself.
    fs.rmSync(path.join(tmp, "acme-users/config/enrollments"));
    fs.mkdirSync(path.join(tmp, "acme-users/config/enrollments"));
    fs.symlinkSync(path.join(tmp, "other-users/config/enrollments"), path.join(tmp, "acme-users/config/enrollments/2027-03"));
    await assert.rejects(writeEnrollmentRecord("acme", record()), /not a plain directory/);
    fs.rmSync(path.join(tmp, "acme-users/config/enrollments/2027-03"));
    fs.mkdirSync(path.join(tmp, "acme-users/config/enrollments/2027-03"));
    fs.symlinkSync(path.join(tmp, "other-users/config/enrollments/x.yaml"), path.join(tmp, `acme-users/config/enrollments/2027-03/${SESSION}.yaml`));
    await assert.rejects(writeEnrollmentRecord("acme", record()));
    assert.deepEqual(fs.readdirSync(path.join(tmp, "other-users/config/enrollments")), []);
  });

  it("a full refund ends access and is kept on record; deleting the refund restores it", async () => {
    await writeEnrollmentRecord("acme", record());
    assert.equal(emailHasOfferingAccess("buyer@example.com", "spring-2027"), true);
    const refund: RefundRecord = { stripeSession: SESSION, offering: "spring-2027", refundedAt: "2027-03-10T12:00:00.000Z", amount: 48000, currency: "usd", source: "stripe" };
    assert.equal(await writeRefundRecord("acme", refund), "created");
    assert.equal(await writeRefundRecord("acme", refund), "exists");
    assert.equal(emailHasOfferingAccess("buyer@example.com", "spring-2027"), false);
    assert.equal(loadEnrollmentRecords("acme").length, 0);
    const all = loadAllEnrollmentRecords("acme");
    assert.equal(all.length, 1);
    assert.equal(all[0]!.refund?.refundedAt, "2027-03-10T12:00:00.000Z");
    fs.rmSync(path.join(tmp, `acme-users/config/refunds/2027-03/${SESSION}.yaml`));
    assert.equal(emailHasOfferingAccess("buyer@example.com", "spring-2027"), true);
  });

  it("expired paid access ends access", async () => {
    await writeEnrollmentRecord("acme", record({ until: "2000-01-01" }));
    assert.equal(emailHasOfferingAccess("buyer@example.com", "spring-2027"), false);
    assert.equal(studentAllowsOffering({ students: [{ email: "b@example.com", offerings: ["x"], until: { x: "2000-01-01" } }] }, "b@example.com", "x"), false);
    assert.equal(customerOfOffering("spring-2027"), "acme");
    assert.equal(loadOffering("spring-2027").enrollment?.amount, 480);
  });
});

describe("GitHub enrollment writer", () => {
  let tmp: string;
  const origCwd = process.cwd();
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "paid-gh-")));
    process.chdir(tmp);
    write(
      path.join(tmp, "config/sources.yaml"),
      "customers:\n  - id: acme\n    sources:\n      - repo: acme/users\n        ref: main\n        path: data\n        tokenEnv: GITHUB_TOKEN_ACME\n        enrollments:\n          tokenEnv: GITHUB_TOKEN_ENROLLMENTS_ACME\n"
    );
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const record: EnrollmentRecord = {
    email: "buyer@example.com",
    offering: "spring-2027",
    paidAt: "2027-03-01T10:00:00.000Z",
    stripeSession: SESSION,
    source: "stripe",
  };
  const env = { GITHUB_TOKEN_ENROLLMENTS_ACME: "ghp_writer" };

  it("creates the file with the write token, on the configured branch and folder, without PII in the message", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response("{}", { status: 201 });
    }) as typeof fetch;
    assert.equal(await writeEnrollmentRecord("acme", record, { fetch: withPrivateRepo(fake), env }), "created");
    assert.equal(calls[0]!.url, `https://api.github.com/repos/acme/users/contents/data/config/enrollments/2027-03/${SESSION}.yaml`);
    assert.equal((calls[0]!.init!.headers as Record<string, string>).authorization, "Bearer ghp_writer");
    const body = JSON.parse(String(calls[0]!.init!.body));
    assert.equal(body.branch, "main");
    assert.equal(body.message, `Enroll in spring-2027 (Stripe ${SESSION})`);
    assert.ok(!body.message.includes("@"));
    assert.deepEqual(validateEnrollmentRecord(yaml.parse(Buffer.from(body.content, "base64").toString("utf8"))), record);
  });

  it("writes nothing to a repository that isn't private, or when GitHub doesn't say", async () => {
    for (const [answer, error] of [
      [() => Response.json({ private: false }), /refusing to write to acme\/users: the repository is not private/],
      [() => Response.json({}), /not private/],
      [() => new Response("{}", { status: 502 }), /could not read acme\/users \(HTTP 502\)/],
    ] as const) {
      const methods: string[] = [];
      const fake = (async (url: string, init?: RequestInit) => {
        methods.push(init?.method ?? "GET");
        return url === "https://api.github.com/repos/acme/users" ? answer() : new Response("{}", { status: 201 });
      }) as typeof fetch;
      await assert.rejects(writeEnrollmentRecord("acme", record, { fetch: fake, env }), error);
      assert.deepEqual(methods, ["GET"]);
    }
  });

  it("is only ready for checkout when the write token is set", () => {
    assert.equal(enrollmentsWritable("acme", env), true);
    assert.equal(enrollmentsWritable("acme", {}), false);
    assert.equal(enrollmentsWritable("acme", { GITHUB_TOKEN_ENROLLMENTS_ACME: "  " }), false);
    assert.equal(enrollmentsWritable("nobody", env), false);
  });

  it("treats an existing file as already recorded, and reports other failures", async () => {
    const existing = (async (_url: string, init?: RequestInit) =>
      new Response("{}", { status: init?.method === "PUT" ? 422 : 200 })) as typeof fetch;
    assert.equal(await writeEnrollmentRecord("acme", record, { fetch: withPrivateRepo(existing), env }), "exists");
    const refused = (async () => new Response("{}", { status: 403 })) as typeof fetch;
    await assert.rejects(writeEnrollmentRecord("acme", record, { fetch: withPrivateRepo(refused), env }), /HTTP 403/);
    await assert.rejects(writeEnrollmentRecord("acme", record, { fetch: withPrivateRepo(refused), env: {} }), /GITHUB_TOKEN_ENROLLMENTS_ACME is not set/);
  });

  /** A branch that takes one commit at a time: a write that arrives during another answers 409, as GitHub's does. */
  function fakeBranch() {
    const files = new Map<string, string>();
    const puts: { url: string; status: number; sha: unknown }[] = [];
    let busy = false;
    const answer = (init: RequestInit | undefined, url: string): Response | Promise<Response> => {
      const file = url.split("?")[0]!;
      if (init?.method !== "PUT") {
        if (files.has(file)) return new Response(files.get(file));
        const inside = [...files.keys()].filter((f) => f.startsWith(`${file}/`));
        return inside.length ? Response.json(inside.map((f) => ({ type: "file", name: f.slice(file.length + 1) }))) : new Response("{}", { status: 404 });
      }
      const { content, sha } = JSON.parse(String(init.body));
      const done = (status: number) => (puts.push({ url: file, status, sha }), new Response("{}", { status }));
      if (busy) return done(409);
      if (files.has(file)) return done(422);
      busy = true;
      return new Promise((resolve) =>
        setTimeout(() => {
          files.set(file, Buffer.from(content, "base64").toString("utf8"));
          busy = false;
          resolve(done(201));
        }, 20)
      );
    };
    return { files, puts, fetch: (async (url: string, init?: RequestInit) => answer(init, url)) as typeof fetch };
  }

  it("two events of one dispute at the same moment: one file, both succeed and agree on who wrote it", async () => {
    const github = fakeBranch();
    const event = (id: string) =>
      recordDispute("acme", { dispute: "dp_1", stripeSession: SESSION, offering: "spring-2027", state: "open", at: "2027-03-10T10:00:00.000Z", source: "stripe", event: id }, {}, { fetch: withPrivateRepo(github.fetch), env });
    const both = await Promise.all([event("evt_created"), event("evt_withdrawn")]);
    assert.deepEqual(both.map((r) => [r.standing?.state, r.writtenBy]), [["open", "evt_created"], ["open", "evt_created"]]);
    assert.equal(github.files.size, 1);
    assert.ok(github.puts.some((p) => p.status === 409));
    assert.match([...github.files.values()][0]!, /event: evt_created/);
  });

  it("two different records at the same moment: both are written, each once and never over a file", async () => {
    const github = fakeBranch();
    const refund: RefundRecord = { stripeSession: "cs_test_zzzzzzzzzzzz", offering: "spring-2027", refundedAt: "2027-03-10T12:00:00.000Z", source: "stripe" };
    const deps = { fetch: withPrivateRepo(github.fetch), env };
    assert.deepEqual(await Promise.all([writeEnrollmentRecord("acme", record, deps), writeRefundRecord("acme", refund, deps)]), ["created", "created"]);
    assert.deepEqual(github.puts.map((p) => p.status), [409, 201, 201]);
    const before = [...github.files.values()];
    assert.equal(await writeEnrollmentRecord("acme", { ...record, email: "other@example.com" }, deps), "exists");
    assert.deepEqual([...github.files.values()], before);
    assert.ok(github.puts.every((p) => p.sha === undefined));
  });

  it("gives up on a conflict that stays, so the caller's own retry takes over", async () => {
    let puts = 0;
    const conflict = (async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") puts++;
      return new Response("{}", { status: init?.method === "PUT" ? 409 : 404 });
    }) as typeof fetch;
    await assert.rejects(writeEnrollmentRecord("acme", record, { fetch: withPrivateRepo(conflict), env }), /HTTP 409/);
    assert.equal(puts, 3);
  });
});

describe("EnrollmentSection with platform checkout", () => {
  const enrollment = { status: "open" as const, amount: 480, price: "$480" };
  const html = (viewer?: Parameters<typeof EnrollmentSection>[0]["viewer"], checkoutProblem?: string) =>
    renderToStaticMarkup(createElement(EnrollmentSection, { offeringSlug: "spring-2027", enrollment, viewer, checkoutProblem }));
  it("asks signed-out visitors to sign in first", () => {
    const out = html({ signedIn: false, enrolled: false, paymentsReady: true });
    assert.match(out, /Sign in to enroll · \$480/);
    assert.match(out, /redirect_url=%2Fp%2Fspring-2027/);
    assert.doesNotMatch(out, /<form/);
  });
  it("keeps codes from a ?code= link through sign-in, and says so", () => {
    const out = html({ signedIn: false, enrolled: false, paymentsReady: true, codes: ["WINTER10", "VIP_2"] });
    assert.match(out, /redirect_url=%2Fp%2Fspring-2027%3Fcode%3DWINTER10%26code%3DVIP_2%26via%3Dsignin"/);
    assert.match(out, /Your discount code <strong>WINTER10, VIP_2<\/strong> will be applied after you sign in/);
  });
  it("posts signed-in buyers to the checkout route", () => {
    const out = html({ signedIn: true, enrolled: false, paymentsReady: true });
    assert.match(out, /<form action="\/p\/spring-2027\/checkout" method="post">/);
    assert.match(out, /Pay &amp; enroll · \$480/);
  });
  it("links enrolled students to the class, and hides payment when it isn't configured", () => {
    assert.match(html({ signedIn: true, enrolled: true, paymentsReady: true }), /Open the class/);
    assert.match(html({ signedIn: true, enrolled: false, paymentsReady: false }), /Enrollment opens soon/);
    assert.match(html({ signedIn: true, enrolled: false, paymentsReady: true }, "unavailable"), /Payments are not available right now/);
  });
  it("says when codes weren't checked after too many that didn't work", () => {
    const price = { list: "$480", total: "$480", lines: [], codes: [], invalidCodes: [] };
    assert.match(html({ signedIn: true, enrolled: false, paymentsReady: true, price: { ...price, codeLimit: true } }), /Too many discount codes that didn&#x27;t work/);
    assert.match(html({ signedIn: true, enrolled: false, paymentsReady: true, price: { ...price, invalidCodes: ["NOPE"] } }), /isn&#x27;t valid/);
    assert.doesNotMatch(html({ signedIn: true, enrolled: false, paymentsReady: true, price }), /role="alert"/);
    assert.match(html({ signedIn: true, enrolled: false, paymentsReady: true }, "code-limit"), /Too many discount codes/);
  });
});

describe("recentPaymentFor", () => {
  const USER = "user_abcdefghij12";
  const NOW = 1_800_000_000;

  it("finds a payment of this user for this course in the last day, not refunded", async () => {
    let asked = "";
    const found = await recentPaymentFor(
      async (q) => ((asked = q), [{ created: NOW - 600, refunded: true }, { created: NOW - 300, refunded: false }, { created: NOW - REPEAT_PAYMENT_WINDOW_SECONDS - 5, refunded: false }]),
      USER,
      "spring-2027",
      NOW
    );
    assert.deepEqual(found, { created: NOW - 300, refunded: false });
    assert.match(asked, /status:"succeeded"/);
    assert.match(asked, /metadata\["user_id"\]:"user_abcdefghij12"/);
    assert.match(asked, /metadata\["offering"\]:"spring-2027"/);
    assert.match(asked, new RegExp(`created>${NOW - REPEAT_PAYMENT_WINDOW_SECONDS}`));
  });

  it("none when every payment was refunded, or nothing was found", async () => {
    assert.equal(await recentPaymentFor(async () => [{ created: NOW - 60, refunded: true }], USER, "spring-2027", NOW), null);
    assert.equal(await recentPaymentFor(async () => [], USER, "spring-2027", NOW), null);
  });

  it("never puts unexpected characters into the search query", async () => {
    let called = false;
    const search = async () => ((called = true), [{ created: NOW, refunded: false }]);
    assert.equal(await recentPaymentFor(search, 'user_x" OR status:"succeeded', "spring-2027", NOW), null);
    assert.equal(await recentPaymentFor(search, USER, 'a" OR x:"b', NOW), null);
    assert.equal(called, false);
  });
});
