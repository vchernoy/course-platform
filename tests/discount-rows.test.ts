import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LoadedDiscountCode } from "../lib/discount-codes";
import { discountDates, discountRows, discountStatus, discountValue } from "../lib/discount-rows";
import type { DiscountRule } from "../lib/discounts";

const day = (d: string) => Date.parse(`${d}T00:00:00Z`);
const NOW = day("2027-03-01");
const rule = (id: string, over: Partial<DiscountRule> = {}): DiscountRule => ({ id, label: id, who: { everyone: true }, offerings: "all", exclusive: false, ...over });

describe("the discounts table of the Enrollments page", () => {
  it("status: stopped, ended, not started, used up, active", () => {
    assert.equal(discountStatus({}, 5, NOW, false), "active");
    assert.equal(discountStatus({ endsMs: NOW }, 0, NOW, true), "stopped");
    assert.equal(discountStatus({ endsMs: NOW }, 0, NOW, false), "ended");
    assert.equal(discountStatus({ startsMs: NOW + 1, maxUses: 1 }, 1, NOW, false), "not started yet");
    assert.equal(discountStatus({ startsMs: NOW, maxUses: 2 }, 1, NOW, false), "active");
    assert.equal(discountStatus({ startsMs: NOW, maxUses: 2 }, 2, NOW, false), "used up");
  });

  it("value: a percent, an amount in the course's currency, or both", () => {
    assert.equal(discountValue({ percent: 15 }, "usd"), "15%");
    assert.equal(discountValue({ amountMinor: 1999 }, "eur"), "€19.99");
    assert.equal(discountValue({ percent: 5, amountMinor: 3000 }, "usd"), "5% + $30");
  });

  it("dates: the last day is the one before the exclusive end", () => {
    assert.equal(discountDates({}), "any time");
    assert.equal(discountDates({ startsMs: day("2027-01-01"), endsMs: day("2027-07-01") }), "2027-01-01 – 2027-06-30");
    assert.equal(discountDates({ startsMs: day("2027-01-01") }), "2027-01-01 – …");
    assert.equal(discountDates({ endsMs: day("2027-07-01") }), "… – 2027-06-30");
  });

  it("lists the discounts for this course, with uses, and who made the ones from the admin", () => {
    const mine = rule("code-abcdefghijkl", { offerings: ["course-a"], endsMs: NOW });
    const code = { id: mine.id, by: "owner@example.com", createdAt: "2027-02-01T00:00:00.000Z", stoppedAt: "2027-03-01T00:00:00Z", rule: mine } as LoadedDiscountCode;
    assert.deepEqual(discountRows([rule("past"), rule("other", { offerings: ["course-b"] }), mine], [code], new Map([["past", 3]]), "course-a", NOW), [
      { rule: rule("past"), uses: 3, status: "active" },
      { rule: mine, uses: 0, status: "stopped", admin: { by: "owner@example.com", createdAt: "2027-02-01T00:00:00.000Z" } },
    ]);
  });
});
