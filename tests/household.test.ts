import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { householdAccessRows, type EnrollmentRecord, type RefundRecord } from "../lib/enrollment-records";
import { enrollmentReport, paidRowsCsv } from "../lib/enrollments-report";
import { foldHousehold, householdEventPath, householdProblem, householdSeats, serializeHouseholdEvent, validateHouseholdEvent, type HouseholdEvent } from "../lib/household";
import { payerRecord } from "../lib/household-payer";
import { validateOfferingContent } from "../lib/offerings";
import yaml from "yaml";

const S = "cs_test_aaaaaaaaaaaa";
const ev = (over: Partial<HouseholdEvent>): HouseholdEvent => ({ stripeSession: S, offering: "c", kind: "request", email: "pat@mail.net", relation: "spouse", at: "2027-03-02T10:00:00.000Z", by: "payer", ...over });
const rec = (over: Partial<EnrollmentRecord & { refund?: RefundRecord }> = {}): EnrollmentRecord & { refund?: RefundRecord } => ({
  email: "payer@mail.net",
  name: "Alex Payer",
  offering: "c",
  paidAt: "2027-03-01T10:00:00.000Z",
  stripeSession: S,
  source: "stripe",
  amount: 48000,
  currency: "usd",
  until: "2027-07-01",
  ...over,
});

describe("household members (#96)", () => {
  it("events: validated, stored without an email in the path, round-trip", () => {
    const e = ev({ email: " Pat@Mail.net " });
    const v = validateHouseholdEvent(e);
    assert.equal(v.email, "pat@mail.net");
    const p = householdEventPath(v);
    assert.match(p, /^config\/household\/cs_test_aaaaaaaaaaaa\/20270302100000000-request-[0-9a-f]{10}\.yaml$/);
    assert.doesNotMatch(p, /@/);
    assert.deepEqual(validateHouseholdEvent(yaml.parse(serializeHouseholdEvent(v))), v);
    assert.throws(() => validateHouseholdEvent({ ...e, kind: "grant" }));
    assert.throws(() => validateHouseholdEvent({ ...e, relation: "cousin" }));
    assert.throws(() => validateHouseholdEvent({ ...e, stripeSession: "x" }));
    assert.throws(() => validateHouseholdEvent({ ...e, by: "someone" }));
  });

  it("fold: request → approve makes a member; decline, remove, re-request", () => {
    const h = foldHousehold([
      ev({}),
      ev({ kind: "approve", at: "2027-03-03T00:00:00.000Z", by: "owner@x.com" }),
      ev({ email: "kid@mail.net", relation: "child", at: "2027-03-04T00:00:00.000Z" }),
      ev({ email: "kid@mail.net", relation: "child", kind: "decline", at: "2027-03-05T00:00:00.000Z", by: "owner@x.com" }),
    ]).get(S)!;
    assert.deepEqual(h.members.map((m) => [m.email, m.relation, m.requestedAt, m.approvedBy]), [["pat@mail.net", "spouse", "2027-03-02T10:00:00.000Z", "owner@x.com"]]);
    assert.deepEqual(h.pending, []);
    assert.deepEqual(h.declined.map((d) => d.email), ["kid@mail.net"]);

    const later = foldHousehold([ev({}), ev({ kind: "approve", at: "2027-03-03T00:00:00.000Z", by: "owner@x.com" }), ev({ kind: "remove", at: "2027-03-06T00:00:00.000Z", by: "owner@x.com" })]).get(S)!;
    assert.deepEqual(later.members, []);
    // Out-of-order files are folded by time; an approve without a request (owner's direct add) works.
    const direct = foldHousehold([ev({ kind: "approve", by: "owner@x.com", email: "mom@mail.net", relation: "parent" })]).get(S)!;
    assert.deepEqual(direct.members.map((m) => [m.email, m.requestedAt]), [["mom@mail.net", undefined]]);
    // An event can't move a payment to another offering.
    const moved = foldHousehold([ev({}), ev({ offering: "other", kind: "approve", at: "2027-03-03T00:00:00.000Z", by: "owner@x.com" })]).get(S)!;
    assert.deepEqual(moved.members, []);
  });

  it("access: members get the payer's offering and until; a refunded or missing payment grants nothing", () => {
    const households = foldHousehold([ev({ kind: "approve", by: "owner@x.com" })]);
    assert.deepEqual(householdAccessRows([rec()], households), [{ email: "pat@mail.net", offering: "c", until: "2027-07-01", payer: "payer@mail.net" }]);
    assert.deepEqual(householdAccessRows([], households), []); // refunded records aren't passed in
    assert.deepEqual(householdAccessRows([rec({ offering: "other" })], households), []);
  });

  it("only the payer of a counting payment can ask", () => {
    const records = [rec(), rec({ email: "x@mail.net", stripeSession: "cs_test_bbbbbbbbbbbb" })];
    assert.equal(payerRecord(records, "c", "PAYER@mail.net")?.stripeSession, S);
    assert.equal(payerRecord(records, "c", "pat@mail.net"), null); // a household member never paid
    assert.equal(payerRecord(records, "other", "payer@mail.net"), null);
  });

  it("request rules: seats, own email, duplicates, existing access, sample domains", () => {
    const base = { payerEmail: "payer@mail.net", email: "pat@mail.net", relation: "spouse", household: undefined, seats: 1, hasAccess: false, countPending: true };
    assert.equal(householdProblem(base), null);
    assert.match(householdProblem({ ...base, seats: 0 })!, /doesn't include/);
    assert.match(householdProblem({ ...base, relation: "cousin" })!, /Choose/);
    assert.match(householdProblem({ ...base, email: "payer@mail.net" })!, /own email/);
    assert.match(householdProblem({ ...base, email: "a@example.com" })!, /real email/);
    assert.match(householdProblem({ ...base, hasAccess: true })!, /already has access/);
    const pending = foldHousehold([ev({ email: "kid@mail.net", relation: "child" })]).get(S);
    assert.match(householdProblem({ ...base, household: pending })!, /already covers one/);
    assert.match(householdProblem({ ...base, email: "kid@mail.net", household: pending })!, /already asked/);
    // The owner approving the pending one: pending requests don't use the seat.
    assert.equal(householdProblem({ ...base, email: "kid@mail.net", relation: "child", household: pending, countPending: false }), null);
    const full = foldHousehold([ev({ kind: "approve", by: "o@x.com" })]).get(S);
    assert.match(householdProblem({ ...base, email: "kid@mail.net", household: full, countPending: false })!, /already covers/);
    assert.equal(householdProblem({ ...base, email: "kid@mail.net", household: full, seats: 2, countPending: false }), null);
  });

  it("offering.yaml householdSeats: default 1, 0 off, validated", () => {
    const o = { title: "T", format: "course", modules: [{ slug: "m", title: "M", lessons: [{ slug: "l", title: "L" }] }] };
    assert.equal(householdSeats(validateOfferingContent(o)), 1);
    assert.equal(householdSeats(validateOfferingContent({ ...o, householdSeats: 0 })), 0);
    assert.equal(householdSeats(validateOfferingContent({ ...o, householdSeats: 3 })), 3);
    assert.throws(() => validateOfferingContent({ ...o, householdSeats: -1 }));
    assert.throws(() => validateOfferingContent({ ...o, householdSeats: 1.5 }));
  });

  it("report: members under their payment, totals, request stats, CSV row per participant", () => {
    const households = foldHousehold([
      ev({}),
      ev({ kind: "approve", at: "2027-03-03T00:00:00.000Z", by: "owner@x.com" }),
      ev({ stripeSession: "cs_test_bbbbbbbbbbbb", email: "kid@mail.net", relation: "child" }),
    ]);
    const records = [
      rec(),
      rec({ email: "b@mail.net", stripeSession: "cs_test_bbbbbbbbbbbb", amount: 24000, listAmount: 48000, codes: ["HALF"], paidAt: "2027-03-02T00:00:00.000Z" }),
      rec({ email: "r@mail.net", stripeSession: "cs_test_rrrrrrrrrrrr", refund: { stripeSession: "cs_test_rrrrrrrrrrrr", offering: "c", refundedAt: "2027-03-05T00:00:00.000Z", source: "stripe" } }),
    ];
    const r = enrollmentReport("c", records, { students: [] }, "2027-03-10", households);
    assert.equal(r.counts.householdMembers, 1);
    assert.equal(r.counts.participants, 3); // two active payers + one member
    assert.deepEqual(r.gross, { usd: 48000 + 24000 + 48000 });
    assert.deepEqual(r.refunds, { usd: 48000 });
    assert.deepEqual(r.revenue, { usd: 72000 });
    assert.deepEqual(r.average, { usd: 36000 });
    assert.deepEqual(r.byDiscount, [{ id: "HALF", payments: 1, off: { usd: 24000 } }]);
    assert.deepEqual(r.householdRequests.spouse, { asked: 1, approved: 1, declined: 0, pending: 0 });
    assert.deepEqual(r.householdRequests.child, { asked: 1, approved: 0, declined: 0, pending: 1 });
    const lines = paidRowsCsv(r.paid).trim().split("\n");
    const member = lines.find((l) => l.startsWith('"pat@mail.net"'))!;
    assert.match(member, /^"pat@mail.net","","household","spouse","payer@mail.net",/);
    assert.equal(lines.length, 1 + 3 + 1);
  });
});
