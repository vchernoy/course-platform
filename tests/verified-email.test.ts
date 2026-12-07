import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { accountEmails, verifiedAccountEmail } from "../lib/verified-email";

const addr = (emailAddress: string, status: string | null) => ({ emailAddress, verification: status ? { status } : null });

describe("verifiedAccountEmail (#91)", () => {
  it("uses the primary address when it is verified", () => {
    const primary = addr(" Me@Example.com ", "verified");
    assert.equal(verifiedAccountEmail({ primaryEmailAddress: primary, emailAddresses: [primary] }), "me@example.com");
  });

  it("ignores an unverified primary and falls back to a verified address", () => {
    const primary = addr("admin@example.com", "unverified");
    const other = addr("me@example.com", "verified");
    assert.equal(verifiedAccountEmail({ primaryEmailAddress: primary, emailAddresses: [primary, other] }), "me@example.com");
  });

  it("returns nothing when no address is verified", () => {
    const primary = addr("admin@example.com", "unverified");
    assert.equal(verifiedAccountEmail({ primaryEmailAddress: primary, emailAddresses: [primary, addr("x@example.com", null)] }), undefined);
    assert.equal(verifiedAccountEmail({ primaryEmailAddress: null, emailAddresses: [] }), undefined);
  });
});

describe("accountEmails (self-referral check)", () => {
  it("lists every verified address, and the primary one too when asked", () => {
    const primary = addr("Main@example.com", "unverified");
    const user = { primaryEmailAddress: primary, emailAddresses: [primary, addr("second@example.com", "verified"), addr("x@example.com", null)] };
    assert.deepEqual(accountEmails(user), ["second@example.com"]);
    assert.deepEqual(accountEmails(user, { withPrimary: true }), ["main@example.com", "second@example.com"]);
    assert.deepEqual(accountEmails({ primaryEmailAddress: null }), []);
  });
});
