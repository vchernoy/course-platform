import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { enrollmentTotals } from "../lib/enrollment-totals";
import type { HouseholdMember } from "../lib/household";
import { moneySumText, moneyText } from "../lib/money-text";

const counts = { active: 3, expired: 1, refunded: 2, disputed: 0, manualActive: 4, householdMembers: 1, participants: 5 };
const report = { counts, gross: { usd: 48000, eur: 9050 }, refunds: {}, revenue: { usd: 48000 }, average: { usd: 24000 } };
const member: HouseholdMember = { email: "kim@example.com", relation: "child", approvedAt: "2027-03-01T00:00:00.000Z", approvedBy: "owner@example.com" };

describe("the numbers at the top of the Enrollments page", () => {
  it("adds the members of households without a payment, only while their host has access", () => {
    const totals = enrollmentTotals(report, [
      { active: true, members: [member, member] },
      { active: false, members: [member] },
    ]);
    assert.deepEqual(totals, [
      ["Paid, active", 3],
      ["Paid, expired", 1],
      ["Refunded", 2],
      ["Added by hand", 4],
      ["Household members", 3],
      ["Participants (paid + household)", 5],
      ["Received (all payments)", "$480 + €90.50"],
      ["Refunded", "—"],
      ["Revenue (net of refunds)", "$480"],
      ["Average payment", "$240"],
    ]);
  });

  it("lists open disputes after the refunds, only when there are some", () => {
    assert.deepEqual(enrollmentTotals({ ...report, counts: { ...counts, disputed: 1 } }, [])[3], ["Payment disputed, access paused", 1]);
  });
});

describe("amounts as text", () => {
  it("in dollars unless a currency is given; a dash when unknown", () => {
    assert.equal(moneyText(48000), "$480");
    assert.equal(moneyText(1999, "eur"), "€19.99");
    assert.equal(moneyText(0), "$0");
    assert.equal(moneyText(undefined, "eur"), "—");
  });
  it("sums by currency", () => {
    assert.equal(moneySumText({ usd: 48000, eur: 0 }), "$480 + €0");
    assert.equal(moneySumText({}), "—");
  });
});
