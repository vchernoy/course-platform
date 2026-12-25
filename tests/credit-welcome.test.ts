import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { welcomeCreditEnrollment, type CreditWelcomeInput } from "../lib/credit-welcome";
import type { OfferingMeta } from "../lib/offerings";

const input: CreditWelcomeInput = {
  customer: "acme",
  email: "student@example.com",
  offering: "spring-2027",
  until: "2027-06-30",
  newsOptIn: false,
  siteOrigin: "https://activepress.app",
};

function fakes(opts: { kitFails?: boolean; offeringFails?: boolean } = {}) {
  const calls = { kit: [] as unknown[][], welcome: [] as unknown[][] };
  const deps = {
    kitSubscribe: (async (...args: unknown[]) => {
      calls.kit.push(args);
      if (opts.kitFails) throw new Error("Kit down");
      return "subscribed";
    }) as never,
    sendWelcomeEmail: (async (...args: unknown[]) => {
      calls.welcome.push(args);
      return "sent";
    }) as never,
    loadOffering: ((slug: string) => {
      if (opts.offeringFails) throw new Error(`no offering ${slug}`);
      return {
        title: "Spring 2027",
        modules: [
          { slug: "m1", title: "One", lessons: [] },
          { slug: "m2", title: "Draft", lessons: [], draft: true },
        ],
      } as unknown as OfferingMeta;
    }) as never,
    loadWelcomeIntro: (() => "Hello!") as never,
  };
  return { calls, deps };
}

describe("welcome after a credit enrollment (lib/credit-welcome.ts)", () => {
  it("sends the welcome email with the access end and without draft modules; no mailing list without consent", async () => {
    const { calls, deps } = fakes();
    await welcomeCreditEnrollment(input, deps);
    assert.equal(calls.kit.length, 0);
    assert.equal(calls.welcome.length, 1);
    const [customer, mail] = calls.welcome[0] as [string, { record: unknown; offeringTitle: string; siteOrigin: string; modules: { slug: string }[]; intro: string }];
    assert.equal(customer, "acme");
    assert.deepEqual(mail.record, { email: "student@example.com", offering: "spring-2027", until: "2027-06-30" });
    assert.equal(mail.offeringTitle, "Spring 2027");
    assert.equal(mail.siteOrigin, "https://activepress.app");
    assert.deepEqual(mail.modules.map((m) => m.slug), ["m1"]);
    assert.equal(mail.intro, "Hello!");
  });

  it("joins the mailing list, tagged with the course, when they ticked the box", async () => {
    const { calls, deps } = fakes();
    await welcomeCreditEnrollment({ ...input, newsOptIn: true }, deps);
    assert.equal(calls.kit.length, 1);
    assert.equal(calls.kit[0]![1], "student@example.com");
    assert.equal(calls.welcome.length, 1);
  });

  it("the account's name greets them, and in Kit only fills an empty first name", async () => {
    const { calls, deps } = fakes();
    await welcomeCreditEnrollment({ ...input, newsOptIn: true, name: "Annie Lee" }, deps);
    assert.deepEqual(calls.kit[0]![3], { firstNameIfNone: "Annie" });
    assert.equal((calls.welcome[0]![1] as { record: { name?: string } }).record.name, "Annie Lee");
  });

  it("one failing doesn't skip the other, and nothing throws", async () => {
    let { calls, deps } = fakes({ kitFails: true });
    await welcomeCreditEnrollment({ ...input, newsOptIn: true }, deps);
    assert.equal(calls.welcome.length, 1);
    ({ calls, deps } = fakes({ offeringFails: true }));
    await welcomeCreditEnrollment({ ...input, newsOptIn: true }, deps);
    assert.equal(calls.kit.length, 1);
  });
});
