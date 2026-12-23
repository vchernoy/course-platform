import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clientIp } from "../lib/client-ip";

// The contact form, the subscribe form and the referral clicks limit by this address; their own tests
// (contact-route, subscribe-limits, referral-sales-page) check that each one uses it.
describe("the client's address (lib/client-ip.ts)", () => {
  for (const [what, headers, expected] of [
    ["the first forwarded one", { "x-forwarded-for": "198.51.100.7, 10.0.0.1", "x-real-ip": "10.0.0.2" }, "198.51.100.7"],
    ["without the spaces around it", { "x-forwarded-for": "  198.51.100.7 ,10.0.0.1" }, "198.51.100.7"],
    ["an IPv6 address as it is", { "x-forwarded-for": "2001:db8:7:7::1" }, "2001:db8:7:7::1"],
    ["else x-real-ip", { "x-real-ip": " 10.0.0.2 " }, "10.0.0.2"],
    ["x-real-ip when the first forwarded one is empty", { "x-forwarded-for": " , 10.0.0.1", "x-real-ip": "10.0.0.2" }, "10.0.0.2"],
    ["none when both are empty", { "x-forwarded-for": "", "x-real-ip": " " }, null],
    ["none without the headers", {}, null],
  ] as [string, Record<string, string>, string | null][]) {
    it(what, () => assert.equal(clientIp(new Headers(headers)), expected));
  }
});
