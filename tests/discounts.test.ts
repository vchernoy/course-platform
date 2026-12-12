import assert from "node:assert/strict";
import { describe, it } from "node:test";
import yaml from "yaml";
import type Stripe from "stripe";
import { buildCheckoutSessionParams, handleStripeEvent, metadataList, platformCheckoutMetadata } from "../lib/checkout";
import {
  addDurationMs,
  mergeDiscountsConfigs,
  parseCodesInput,
  priceWith,
  quote,
  validateDiscountsContent,
  type DiscountsConfig,
  type QuoteContext,
} from "../lib/discounts";
import { emailsFromGroupFile } from "../lib/discounts-load";
import { validateEnrollmentRecord, type EnrollmentRecord } from "../lib/enrollment-records";
import { validateOfferingContent } from "../lib/offerings";

const NOW = Date.parse("2027-01-10T12:00:00Z");
const ALICE = "alice@example.com"; // past student
const BOB = "bob@example.com"; // nobody special

const CONFIG = validateDiscountsContent(
  yaml.parse(`
groups:
  past-students:
    offerings: [basics-2026]
    emails: [extra@example.com]
limits:
  maxPercent: 70
discounts:
  - id: past-students
    label: Past student
    percent: 50
    who: { group: past-students }
  - id: early-bird
    label: Early bird
    amount: 80
    until: 2027-01-15
  - id: anna
    label: Friend of Anna
    code: anna20
    amount: 20
    who: { email: ${ALICE} }
  - id: winter
    label: Winter sale
    code: WINTER10
    percent: 10
    maxUses: 2
    from: 2027-01-01
    validFor: 2 weeks
  - id: vip
    label: VIP
    code: VIP-ONLY
    percent: 60
    exclusive: true
    offerings: [spring-2027]
`)
);

function ctx(over: Partial<QuoteContext> = {}): QuoteContext {
  return {
    offeringSlug: "spring-2027",
    listMinor: 48000,
    email: BOB,
    groups: new Set(),
    codes: [],
    nowMs: NOW,
    usesById: new Map(),
    usesByIdAndEmail: new Map(),
    ...over,
  };
}

describe("discounts.yaml validation", () => {
  it("parses groups, limits and rules, with dates, codes and durations", () => {
    assert.deepEqual(CONFIG.groups["past-students"], { emails: ["extra@example.com"], offerings: ["basics-2026"], files: [] });
    assert.equal(CONFIG.limits.maxPercent, 70);
    const byId = Object.fromEntries(CONFIG.discounts.map((d) => [d.id, d]));
    assert.equal(byId.anna!.code, "ANNA20", "codes are case-insensitive (stored upper-case)");
    assert.equal(byId.anna!.amountMinor, 2000);
    assert.equal(byId["early-bird"]!.endsMs, Date.parse("2027-01-16T00:00:00Z"), "a date in until: means through that day");
    assert.equal(byId.winter!.endsMs, Date.parse("2027-01-15T00:00:00Z"), "validFor counts from from:");
    assert.deepEqual(byId["past-students"]!.who, { emails: [], groups: ["past-students"] });
    assert.deepEqual(byId["early-bird"]!.who, { everyone: true });
  });

  it("rejects mistakes with a message that names the problem", () => {
    const bad = (s: string) => () => validateDiscountsContent(yaml.parse(s));
    assert.throws(bad("discounts:\n  - id: x\n    label: X\n"), /needs percent or amount/);
    assert.throws(bad("discounts:\n  - id: x\n    percent: 120\n"), /percent/);
    assert.throws(bad("discounts:\n  - id: x\n    amount: 1.234\n"), /amount/);
    assert.throws(bad("discounts:\n  - id: x\n    percent: 5\n    who: { group: nope }\n"), /group "nope" is not defined/);
    assert.throws(bad("discounts:\n  - id: x\n    percent: 5\n  - id: x\n    percent: 5\n"), /used twice/);
    assert.throws(bad("discounts:\n  - id: x\n    percent: 5\n    code: ab\n"), /code/);
    assert.throws(bad("discounts:\n  - id: x\n    percent: 5\n    validFor: 2 days\n"), /needs from/);
    assert.throws(bad("limits:\n  minPrice: 0.1\n"), /0.50/);
    assert.throws(bad("groups:\n  g:\n    file: ../../secrets.yaml\n"), /not a valid name/);
    assert.deepEqual(validateDiscountsContent(null), { groups: {}, limits: {}, discounts: [] });
    // Keys present but empty (only comments under them) mean "none".
    assert.deepEqual(validateDiscountsContent(yaml.parse("groups:\nlimits:\ndiscounts:\n")), { groups: {}, limits: {}, discounts: [] });
  });

  it("accepts amounts with cents despite floating point (19.99 * 100 = 1998.9999999999998)", () => {
    const c = validateDiscountsContent(yaml.parse("limits:\n  maxAmount: 10.2\ndiscounts:\n  - id: a\n    amount: 19.99\n  - id: b\n    amount: 0.29\n"));
    assert.deepEqual(c.discounts.map((d) => d.amountMinor), [1999, 29]);
    assert.equal(c.limits.maxAmountMinor, 1020);
  });

  it("merges files: groups combine, rules must be unique, strictest limits win", () => {
    const a = validateDiscountsContent(yaml.parse("groups:\n  g:\n    emails: [a@x.com]\nlimits:\n  maxPercent: 80\n  minPrice: 5\ndiscounts:\n  - id: one\n    percent: 5\n"));
    const b = validateDiscountsContent(yaml.parse("groups:\n  g:\n    emails: [b@x.com]\nlimits:\n  maxPercent: 60\n  minPrice: 2\n"));
    const m = mergeDiscountsConfigs([a, b]);
    assert.deepEqual(m.groups.g!.emails, ["a@x.com", "b@x.com"]);
    assert.equal(m.limits.maxPercent, 60);
    assert.equal(m.limits.minPriceMinor, 500);
    assert.throws(() => mergeDiscountsConfigs([a, a]), /two files/);
  });
});

describe("pricing", () => {
  it("everyone gets automatic discounts with no code (early bird)", () => {
    const q = quote(CONFIG, ctx());
    assert.equal(q.totalMinor, 40000);
    assert.deepEqual(q.applied.map((a) => a.id), ["early-bird"]);
  });

  it("group members get their discount automatically; percents apply before fixed amounts", () => {
    const q = quote(CONFIG, ctx({ email: ALICE, groups: new Set(["past-students"]) }));
    // 480 - 50% = 240, then - 80 = 160 (fixed after percent: better for the buyer than 200)
    assert.equal(q.totalMinor, 16000);
    assert.deepEqual(q.applied.map((a) => [a.id, a.savedMinor]), [["past-students", 24000], ["early-bird", 8000]]);
  });

  it("a code tied to one login works only for that login; unknown codes are reported, not explained", () => {
    const alice = quote(CONFIG, ctx({ email: ALICE, codes: ["anna20"] }));
    assert.equal(alice.totalMinor, 38000);
    assert.deepEqual(alice.invalidCodes, []);
    const bob = quote(CONFIG, ctx({ codes: ["ANNA20", "NOPE1234"] }));
    assert.equal(bob.totalMinor, 40000);
    assert.deepEqual(bob.invalidCodes, ["ANNA20", "NOPE1234"]);
  });

  it("codes and automatic discounts stack, then the limits cap the total discount", () => {
    // 50% + 10% = 60% off 480 = 192 left, -80 -20 = 92 → capped at 70% off: 144
    const q = quote(CONFIG, ctx({ email: ALICE, groups: new Set(["past-students"]), codes: ["winter10", "ANNA20"] }));
    assert.equal(q.totalMinor, 14400);
    assert.equal(q.discountMinor, 33600);
    assert.equal(q.applied.reduce((s, a) => s + a.savedMinor, 0), q.discountMinor, "savings add up to the discount");
  });

  it("an exclusive discount is used alone, only when that is cheaper for the buyer", () => {
    const q = quote(CONFIG, ctx({ codes: ["VIP-ONLY"] }));
    // VIP alone: 480 - 60% = 192 beats early bird alone (400)
    assert.deepEqual(q.applied.map((a) => a.id), ["vip"]);
    assert.equal(q.totalMinor, 19200);
    const other = quote(CONFIG, ctx({ offeringSlug: "other", codes: ["VIP-ONLY"] }));
    assert.deepEqual(other.invalidCodes, ["VIP-ONLY"], "scoped to its offerings");
  });

  it("respects time windows and use limits", () => {
    assert.deepEqual(quote(CONFIG, ctx({ nowMs: Date.parse("2027-01-16T00:00:00Z") })).applied, [], "early bird ended");
    assert.deepEqual(quote(CONFIG, ctx({ nowMs: Date.parse("2026-12-31T23:00:00Z"), codes: ["WINTER10"] })).invalidCodes, ["WINTER10"], "not started");
    assert.deepEqual(quote(CONFIG, ctx({ codes: ["WINTER10"], usesById: new Map([["winter", 2]]) })).invalidCodes, ["WINTER10"], "maxUses reached");
    const perUser = validateDiscountsContent(yaml.parse("discounts:\n  - id: once\n    percent: 10\n    maxUsesPerUser: 1\n"));
    assert.equal(quote(perUser, ctx()).totalMinor, 43200);
    assert.equal(quote(perUser, ctx({ usesByIdAndEmail: new Map([[`once|${BOB}`, 1]]) })).totalMinor, 48000);
    assert.equal(quote(perUser, ctx({ email: null })).totalMinor, 48000, "per-user limits need a signed-in buyer");
  });

  it("never goes below the minimum price ($1 by default)", () => {
    const free = validateDiscountsContent(yaml.parse("discounts:\n  - id: all\n    percent: 100\n"));
    assert.equal(priceWith(free.discounts, 48000, {}).totalMinor, 100);
    assert.equal(priceWith(free.discounts, 48000, { minPriceMinor: 5000 }).totalMinor, 5000);
    assert.equal(priceWith(free.discounts, 48000, { maxAmountMinor: 10000 }).totalMinor, 38000);
  });

  it("reads codes from a form or query string", () => {
    assert.deepEqual(parseCodesInput(["a1b2, c3d4", "A1B2"]), ["A1B2", "C3D4"]);
    assert.deepEqual(parseCodesInput(undefined), []);
  });

  it("reads group files that list emails or mappings with email:", () => {
    assert.deepEqual(emailsFromGroupFile(["A@x.com", { email: "b@x.com", name: "B" }, { name: "no email" }], "f"), ["a@x.com", "b@x.com"]);
    assert.throws(() => emailsFromGroupFile({ a: 1 }, "f"), /list/);
  });
});

describe("checkout and webhook with discounts", () => {
  const offering = validateOfferingContent(
    yaml.parse("title: Spring 2027\nformat: course\nvisibility: public\nmodules:\n  - slug: m\n    title: M\n    lessons:\n      - slug: l\n        title: L\nenrollment:\n  status: open\n  amount: 480\n")
  );
  const q = quote(CONFIG as DiscountsConfig, ctx({ email: ALICE, groups: new Set(["past-students"]), codes: ["ANNA20"] }));
  const params = buildCheckoutSessionParams({ offeringSlug: "spring-2027", offering, customer: "acme", userId: "user_1", email: ALICE, origin: "https://x.example", quote: q });

  it("charges the discounted price and records what was applied", () => {
    assert.equal(params.line_items?.[0]?.price_data?.unit_amount, q.totalMinor);
    assert.match(String(params.line_items?.[0]?.price_data?.product_data?.name), /Past student/);
    assert.equal(params.metadata?.list_amount, "48000");
    assert.equal(params.metadata?.discounts, "past-students,early-bird,anna");
    assert.equal(params.metadata?.codes, "ANNA20");
    const meta = platformCheckoutMetadata({ metadata: params.metadata as Stripe.Metadata });
    assert.deepEqual([meta?.listAmount, meta?.discounts, meta?.codes], [48000, ["past-students", "early-bird", "anna"], ["ANNA20"]]);
  });

  it("the webhook writes the discounts into the enrollment record", async () => {
    const written: EnrollmentRecord[] = [];
    const event = {
      type: "checkout.session.completed",
      created: NOW / 1000,
      data: { object: { id: "cs_test_a1B2c3D4e5F6g7H8i9J0", payment_status: "paid", metadata: params.metadata, amount_total: q.totalMinor, currency: "usd" } },
    } as unknown as Stripe.Event;
    await handleStripeEvent(event, {
      loadOffering: () => offering,
      customerOfOffering: () => "acme",
      writeRecord: async (_c, r) => {
        written.push(r);
        return "created";
      },
    });
    assert.equal(written[0]!.amount, q.totalMinor);
    assert.equal(written[0]!.listAmount, 48000);
    assert.deepEqual(written[0]!.discounts, ["past-students", "early-bird", "anna"]);
    assert.deepEqual(written[0]!.codes, ["ANNA20"]);
    assert.deepEqual(validateEnrollmentRecord(JSON.parse(JSON.stringify(written[0]))), written[0], "the record validates");
  });

  it("with a credit the buyer pays by card (a delayed method would settle after the credit's hold)", () => {
    const withCredit = { listMinor: 48000, totalMinor: 38000, discountMinor: 10000, invalidCodes: [], applied: [{ id: "credit-aaaaaaaaaaaa", label: "Credit", amountMinor: 10000, savedMinor: 10000 }] };
    const p = buildCheckoutSessionParams({ offeringSlug: "spring-2027", offering, customer: "acme", userId: "u", email: BOB, origin: "https://x.example", quote: withCredit });
    assert.deepEqual(p.allowed_payment_method_types, ["card"]);
    assert.equal(params.allowed_payment_method_types, undefined, "other discounts leave the methods to the Stripe Dashboard");
  });

  it("without discounts the checkout is unchanged", () => {
    const plain = buildCheckoutSessionParams({ offeringSlug: "spring-2027", offering, customer: "acme", userId: "u", email: BOB, origin: "https://x.example" });
    assert.equal(plain.line_items?.[0]?.price_data?.unit_amount, 48000);
    assert.equal(plain.metadata?.discounts, undefined);
    assert.equal(plain.allowed_payment_method_types, undefined);
  });
});

describe("discount bookkeeping edge cases", () => {
  it("validFor in months clamps to the target month's last day and keeps the time", () => {
    const at = (iso: string) => Date.parse(iso);
    assert.equal(new Date(addDurationMs(at("2027-01-31T10:00:00Z"), { count: 1, unit: "month" })).toISOString(), "2027-02-28T10:00:00.000Z");
    assert.equal(new Date(addDurationMs(at("2028-02-29T00:00:00Z"), { count: 1, unit: "year" })).toISOString(), "2029-02-28T00:00:00.000Z");
    assert.equal(new Date(addDurationMs(at("2027-03-15T08:30:00Z"), { count: 2, unit: "month" })).toISOString(), "2027-05-15T08:30:00.000Z");
  });

  it("records every discount id in Stripe metadata, split under 500 characters, and reads them back", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `${"x".repeat(60)}-${String(i).padStart(2, "0")}`);
    const meta = metadataList("discounts", ids);
    assert.ok(Object.keys(meta).length > 1);
    for (const v of Object.values(meta)) assert.ok(v.length <= 500);
    const parsed = platformCheckoutMetadata({
      metadata: { source: "course-platform", offering: "o", customer: "c", user_id: "u", email: "a@x.com", ...meta },
    } as unknown as Stripe.Checkout.Session);
    assert.deepEqual(parsed?.discounts, ids);
    assert.throws(() => metadataList("discounts", Array.from({ length: 200 }, () => "y".repeat(63))), /too many/);
  });
});
