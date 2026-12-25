import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canAdminSeeEnrollmentsFromConfig, validateAdminsContent } from "../lib/admins";
import type { EnrollmentRecord, RefundRecord } from "../lib/enrollment-records";
import { enrollmentReport, paidRowsCsv } from "../lib/enrollments-report";

const rec = (over: Partial<EnrollmentRecord & { refund?: RefundRecord }>): EnrollmentRecord & { refund?: RefundRecord } => ({
  email: "a@x.com",
  offering: "c",
  paidAt: "2027-03-01T10:00:00.000Z",
  stripeSession: "cs_test_aaaaaaaaaaaa",
  source: "stripe",
  amount: 48000,
  currency: "usd",
  ...over,
});

describe("enrollment report", () => {
  const records = [
    rec({}),
    rec({ email: "b@x.com", stripeSession: "cs_test_bbbbbbbbbbbb", paidAt: "2027-03-05T10:00:00.000Z", amount: 24000, listAmount: 48000, discounts: ["xl-alumni-half"], codes: ["HALF"], until: "2027-07-05" }),
    rec({ email: "c@x.com", stripeSession: "cs_test_cccccccccccc", until: "2027-01-01" }),
    rec({ email: "d@x.com", stripeSession: "cs_test_dddddddddddd", refund: { stripeSession: "cs_test_dddddddddddd", offering: "c", refundedAt: "2027-03-09T00:00:00.000Z", source: "stripe" } }),
    rec({ email: "e@x.com", stripeSession: "cs_test_eeeeeeeeeeee", offering: "other" }),
  ];
  const manual = { students: [{ email: "helper@x.com", offerings: ["c"] }, { email: "old@x.com", offerings: ["c"], until: { c: "2026-01-01" } }, { email: "x@x.com", offerings: ["other"] }] };
  const r = enrollmentReport("c", records, manual, "2027-03-10");

  it("lists this offering's payments newest first, with status, and hand-added students", () => {
    assert.deepEqual(r.paid.map((p) => [p.email, p.status]), [["b@x.com", "active"], ["a@x.com", "active"], ["c@x.com", "expired"], ["d@x.com", "refunded"]]);
    assert.equal(r.paid[3]!.refundedAt, "2027-03-09T00:00:00.000Z");
    assert.deepEqual(r.manual, [{ email: "helper@x.com", status: "active" }, { email: "old@x.com", until: "2026-01-01", status: "expired" }]);
    assert.deepEqual(r.counts, { active: 2, expired: 1, refunded: 1, disputed: 0, manualActive: 1, householdMembers: 0, participants: 2 });
  });

  it("revenue leaves refunds out", () => {
    assert.deepEqual(r.revenue, { usd: 48000 + 24000 + 48000 });
  });

  it("CSV quotes every field and defuses spreadsheet formulas", () => {
    const csv = paidRowsCsv([{ ...r.paid[0]!, name: '=HYPERLINK("x")' }]);
    const [head, row] = csv.trim().split("\n");
    assert.match(head!, /^email,name,role,relation,payer_email,paid_at,amount/);
    assert.match(row!, /^"b@x.com","'=HYPERLINK\(""x""\)","payer","","","2027-03-05T10:00:00.000Z","240.00","usd","480.00","xl-alumni-half","HALF","2027-07-05","active"/);
  });

  it("only owners see enrollments", () => {
    const config = validateAdminsContent({
      admins: [
        { email: "owner@x.com", role: "owner", offerings: ["c"] },
        { email: "editor@x.com", role: "editor", offerings: ["c"] },
        { email: "viewer@x.com", role: "viewer", offerings: ["c"] },
        { email: "other-owner@x.com", role: "owner", offerings: ["other"] },
      ],
    });
    assert.equal(canAdminSeeEnrollmentsFromConfig(config, "owner@x.com", "c"), true);
    for (const e of ["editor@x.com", "viewer@x.com", "other-owner@x.com", "nobody@x.com", undefined]) {
      assert.equal(canAdminSeeEnrollmentsFromConfig(config, e, "c"), false, String(e));
    }
  });
});

describe("repeat payments", () => {
  const refund = (s: string) => ({ stripeSession: s, offering: "c", refundedAt: "2027-03-09T00:00:00.000Z", source: "stripe" as const });
  const r = enrollmentReport(
    "c",
    [
      rec({ email: "A@x.com" }),
      rec({ stripeSession: "cs_test_a2a2a2a2a2a2", paidAt: "2027-03-04T10:00:00.000Z" }),
      rec({ stripeSession: "cs_test_a3a3a3a3a3a3", refund: refund("cs_test_a3a3a3a3a3a3") }),
      rec({ email: "b@x.com", stripeSession: "cs_test_bbbbbbbbbbbb", until: "2027-01-01" }),
      rec({ email: "b@x.com", stripeSession: "cs_test_b2b2b2b2b2b2" }),
    ],
    { students: [] },
    "2027-03-10"
  );

  it("marks a buyer's active payments when there is more than one; refunds and renewals after expiry don't count", () => {
    assert.deepEqual(r.paid.map((p) => [p.stripeSession, p.paidTimes]), [
      ["cs_test_a2a2a2a2a2a2", 2],
      ["cs_test_aaaaaaaaaaaa", 2],
      ["cs_test_a3a3a3a3a3a3", undefined],
      ["cs_test_bbbbbbbbbbbb", undefined],
      ["cs_test_b2b2b2b2b2b2", undefined],
    ]);
    assert.equal(r.repeatBuyers, 1);
  });
});
