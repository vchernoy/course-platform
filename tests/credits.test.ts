import assert from "node:assert/strict";
import { describe, it } from "node:test";
import yaml from "yaml";
import {
  bestCredit,
  creditApplies,
  creditEnrollmentPath,
  creditPath,
  creditsGivenFor,
  newCreditId,
  serializeCredit,
  serializeCreditEnrollment,
  validateCredit,
  validateCreditEnrollment,
  type Credit,
} from "../lib/credits";
import { validateDiscountsContent } from "../lib/discounts";
import { canAdminOwnAllOfferingsFromConfig, validateAdminsContent } from "../lib/admins";
import { studentsFromCreditEnrollments } from "../lib/students";
import { quoteWithFreeCredit } from "../lib/credit-reserve";

const NOW = Date.parse("2027-03-01T12:00:00Z");
const credit = (over: Partial<Credit>): Credit => ({
  id: newCreditId(),
  email: "anna@example.com",
  percent: 100,
  offerings: "all",
  createdAt: "2027-01-01T00:00:00.000Z",
  source: "platform",
  ...over,
});
const buyer = { email: "Anna@Example.com", offering: "fall", currency: "usd", priceMinor: 40000, nowMs: NOW };

describe("credits", () => {
  it("round-trip through YAML", () => {
    const c = credit({ amount: 40000, currency: "usd", percent: undefined, offerings: ["fall", "spring"], until: "2027-12-31", fromOffering: "spring" });
    delete c.percent;
    assert.deepEqual(validateCredit(yaml.parse(serializeCredit(c))), c);
    const e = { creditId: c.id, email: "anna@example.com", userId: "user_AAAAAAAAAAAA", offering: "fall", enrolledAt: "2027-03-01T12:00:00.000Z", until: "2027-06-01", source: "credit" as const };
    assert.deepEqual(validateCreditEnrollment(yaml.parse(serializeCreditEnrollment(e))), e);
    assert.match(creditPath(c.id), /^config\/credits\/credit-[a-z0-9]{12}\.yaml$/);
    assert.equal(creditEnrollmentPath(c.id), `config/credit-enrollments/${c.id}.yaml`);
    assert.throws(() => creditPath("../x"));
    // Slugs YAML would read as numbers, booleans or null stay strings.
    const odd = credit({ offerings: ["2027", "true", "null"], fromOffering: "2026" });
    assert.deepEqual(validateCredit(yaml.parse(serializeCredit(odd))), odd);
    const oddE = { ...e, offering: "2027", discounts: ["spring-promo"] };
    assert.deepEqual(validateCreditEnrollment(yaml.parse(serializeCreditEnrollment(oddE))), oddE);
  });
  it("given for a course: newest first, whatever course they can be used for", () => {
    const old = credit({ fromOffering: "spring" });
    const recent = credit({ fromOffering: "spring", offerings: ["fall"], createdAt: "2027-02-01T00:00:00.000Z" });
    const all = [old, credit({ fromOffering: "fall", offerings: ["spring"] }), credit({}), recent];
    assert.deepEqual(creditsGivenFor(all, "spring"), [recent, old]);
    assert.equal(all[0], old);
  });
  it("rejects bad credits", () => {
    assert.throws(() => validateCredit({ ...credit({}), percent: 0 }), /percent/);
    assert.throws(() => validateCredit({ ...credit({}), amount: 100, currency: "usd" }), /one of them/);
    assert.throws(() => validateCredit({ ...credit({ percent: undefined }), amount: 100 }), /currency/);
    assert.throws(() => validateCredit({ ...credit({}), offerings: [] }), /offerings/);
  });
  it("belongs to one email, its courses, until its last day, in its currency", () => {
    const c = credit({ offerings: ["fall"], until: "2027-03-01" });
    assert.equal(creditApplies(c, "ANNA@example.com", "fall", "usd", NOW), true);
    assert.equal(creditApplies(c, "bob@example.com", "fall", "usd", NOW), false);
    assert.equal(creditApplies(c, "anna@example.com", "spring", "usd", NOW), false);
    assert.equal(creditApplies(c, "anna@example.com", "fall", "usd", Date.parse("2027-03-02T00:00:00Z")), false);
    assert.equal(creditApplies(credit({ amount: 100, currency: "eur", percent: undefined }), "anna@example.com", "fall", "usd", NOW), false);
  });
  it("uses the best unused credit, once; leaves nothing below Stripe's minimum", () => {
    const small = credit({ amount: 10000, currency: "usd", percent: undefined });
    const full = credit({});
    assert.deepEqual(bestCredit([small, full], new Set(), buyer), { credit: full, savedMinor: 40000, totalMinor: 0 });
    assert.equal(bestCredit([small, full], new Set([full.id]), buyer)!.totalMinor, 30000);
    assert.equal(bestCredit([small, full], new Set([full.id, small.id]), buyer), null);
    const almost = credit({ amount: 39970, currency: "usd", percent: undefined });
    assert.deepEqual(bestCredit([almost], new Set(), buyer), { credit: almost, savedMinor: 40000, totalMinor: 0 });
  });
  it("a credit enrollment gives access like a students.yaml row", () => {
    const s = studentsFromCreditEnrollments([{ creditId: newCreditId(), email: "anna@example.com", offering: "fall", enrolledAt: "2027-03-01T12:00:00Z", until: "2027-06-01", source: "credit" }]);
    assert.deepEqual(s.students[0]!.offerings, ["fall"]);
    assert.equal(s.students[0]!.until!.fall, "2027-06-01");
  });
  it("a credit for any course needs an owner of every course", () => {
    const config = validateAdminsContent({
      admins: [
        { email: "all@x.com", role: "owner", offerings: ["*"] },
        { email: "one@x.com", role: "owner", offerings: ["c"] },
        { email: "ed@x.com", role: "editor", offerings: ["*"] },
      ],
    });
    assert.equal(canAdminOwnAllOfferingsFromConfig(config, "all@x.com"), true);
    assert.equal(canAdminOwnAllOfferingsFromConfig(config, "one@x.com"), false);
    assert.equal(canAdminOwnAllOfferingsFromConfig(config, "ed@x.com"), false);
  });
  it("credit ids are reserved in discounts.yaml", () => {
    assert.throws(() => validateDiscountsContent({ discounts: [{ id: "credit-abc", amount: 5 }] }), /reserved/);
  });
});

describe("quoteWithFreeCredit", () => {
  // The quote picks the best credit not excluded: a (worth most), then b; none left: no credit.
  const order = ["credit-aaaaaaaaaaaa", "credit-bbbbbbbbbbbb"];
  const quoteFor = (excluded: ReadonlySet<string>) => {
    const id = order.find((c) => !excluded.has(c));
    return { applied: id ? [{ id }] : [] };
  };
  const isCredit = (id: string) => id.startsWith("credit-");

  it("uses the next credit when the best one is held by another checkout", async () => {
    const r = await quoteWithFreeCredit(quoteFor, isCredit, async (id) => id !== order[0]);
    assert.deepEqual(r.quote?.applied, [{ id: order[1] }]);
    assert.equal(r.heldElsewhere, false);
  });

  it("reports when every credit is held elsewhere", async () => {
    const r = await quoteWithFreeCredit(quoteFor, isCredit, async () => false);
    assert.deepEqual(r.quote?.applied, []);
    assert.equal(r.heldElsewhere, true);
  });

  it("keeps the best credit when it is free, and a quote without credits as is", async () => {
    const tried: string[] = [];
    const r = await quoteWithFreeCredit(quoteFor, isCredit, async (id) => (tried.push(id), true));
    assert.deepEqual(r.quote?.applied, [{ id: order[0] }]);
    assert.deepEqual(tried, [order[0]]);
    const none = await quoteWithFreeCredit(() => ({ applied: [{ id: "early" }] }), isCredit, async () => false);
    assert.equal(none.heldElsewhere, false);
  });
});
