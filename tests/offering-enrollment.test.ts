import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatMoney, parseEnrollment } from "../lib/offering-enrollment";

describe("enrollment: in offering.yaml", () => {
  it("reads every field, and writes the price from the amount when there is none", () => {
    assert.equal(parseEnrollment(undefined), undefined);
    assert.deepEqual(parseEnrollment({ status: "closed" }), { status: "closed" });
    const open = parseEnrollment({ status: "open", amount: 99.5, currency: " EUR ", note: " n ", waitlistUrl: " https://example.com/w " });
    assert.deepEqual(open, { status: "open", note: "n", amount: 99.5, currency: "eur", waitlistUrl: "https://example.com/w", price: "€99.50" });
    assert.deepEqual(parseEnrollment({ status: "open", price: " Free ", paymentUrl: "HTTPS://buy.example" }), { status: "open", price: "Free", paymentUrl: "https://buy.example/" });
  });

  it("refuses what it can't read, the first problem first", () => {
    const error = (raw: unknown, text: string) => assert.throws(() => parseEnrollment(raw), { message: `offering.yaml: ${text}` });
    for (const bad of [null, [], "open", 480]) error(bad, "enrollment must be a mapping");
    const wrong = { price: "", note: null, amount: "480", currency: 1, paymentUrl: 1, waitlistUrl: "http://example.com" };
    error({ ...wrong, status: "Open" }, 'enrollment.status must be "open", "closed" or "waitlist"');
    const open = { ...wrong, status: "open" };
    error(open, "enrollment.price must be a non-empty string");
    error({ ...open, price: "$5" }, "enrollment.note must be a non-empty string");
    const amount = "enrollment.amount must be a price like 480 or 99.50 (major units, more than 0)";
    for (const bad of ["480", 0, -1, 100001, NaN, Infinity, null]) error({ ...open, price: "$5", note: "n", amount: bad }, amount);
    error({ ...open, price: "$5", note: "n", amount: 1.005 }, "enrollment.amount can have at most 2 decimals");
    error({ ...open, price: "$5", note: "n", amount: 5 }, "enrollment.currency must be one of usd, eur, gbp, cad, aud");
    error({ status: "open", paymentUrl: 1, waitlistUrl: 1 }, "enrollment.paymentUrl must be an https URL");
    error({ status: "waitlist", waitlistUrl: "mailto:a@example.com" }, "enrollment.waitlistUrl must be an https URL");
  });

  it("open enrollment needs exactly one way to pay", () => {
    const url = "https://buy.example/x";
    assert.throws(() => parseEnrollment({ status: "open", price: "$5" }), /enrollment\.amount or enrollment\.paymentUrl is required/);
    for (const status of ["open", "closed", "waitlist"]) assert.throws(() => parseEnrollment({ status, amount: 5, paymentUrl: url }), /not both/, status);
  });

  it("formatMoney leaves out the cents of a whole price, and survives an unknown currency", () => {
    assert.deepEqual([formatMoney(480, "usd"), formatMoney(99.5, "usd"), formatMoney(480, "not a currency")], ["$480", "$99.50", "480 NOT A CURRENCY"]);
  });
});
