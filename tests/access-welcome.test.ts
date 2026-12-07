import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { welcomeAccessGrant, type AccessWelcomeInput } from "../lib/access-welcome";

const input: AccessWelcomeInput = { customer: "acme", email: "student@example.com", offering: "spring-2027", siteOrigin: "https://activepress.app" };

function fakes(opts: { result?: "sent" | "disabled" | "failed"; offeringFails?: boolean; sendThrows?: boolean } = {}) {
  const calls: unknown[][] = [];
  const deps = {
    sendWelcomeEmail: (async (...args: unknown[]) => {
      calls.push(args);
      if (opts.sendThrows) throw new Error("network");
      return opts.result ?? "sent";
    }) as never,
    loadOffering: ((slug: string) => {
      if (opts.offeringFails) throw new Error(`no offering ${slug}`);
      return {
        title: "Spring 2027",
        modules: [
          { slug: "l1", title: "Lesson 1" },
          { slug: "l2", title: "Draft lesson", draft: true },
        ],
      };
    }) as never,
    loadWelcomeIntro: (() => "Привет!") as never,
  };
  return { calls, deps };
}

describe("welcome after an owner gives access (lib/access-welcome.ts)", () => {
  it("sends the buyer's welcome email, marked as opening soon, with the access end and without drafts", async () => {
    const { calls, deps } = fakes();
    assert.equal(await welcomeAccessGrant({ ...input, until: "2027-06-30" }, deps), "sent");
    assert.equal(calls.length, 1);
    const [customer, mail] = calls[0] as [string, Record<string, unknown>];
    assert.equal(customer, "acme");
    assert.deepEqual(mail.record, { email: "student@example.com", offering: "spring-2027", until: "2027-06-30" });
    assert.equal(mail.offeringTitle, "Spring 2027");
    assert.equal(mail.intro, "Привет!");
    assert.equal(mail.opensSoon, true);
    assert.deepEqual((mail.modules as { slug: string }[]).map((m) => m.slug), ["l1"]);
  });

  it("no end date when the access has none", async () => {
    const { calls, deps } = fakes();
    await welcomeAccessGrant(input, deps);
    assert.deepEqual((calls[0]![1] as { record: unknown }).record, { email: "student@example.com", offering: "spring-2027" });
  });

  it("a resend to someone who already has access doesn't say it opens soon", async () => {
    const { calls, deps } = fakes();
    await welcomeAccessGrant({ ...input, opensSoon: false }, deps);
    assert.equal((calls[0]![1] as { opensSoon?: boolean }).opensSoon, undefined);
  });

  it("passes on disabled and failed; never throws", async () => {
    assert.equal(await welcomeAccessGrant(input, fakes({ result: "disabled" }).deps), "disabled");
    assert.equal(await welcomeAccessGrant(input, fakes({ result: "failed" }).deps), "failed");
    assert.equal(await welcomeAccessGrant(input, fakes({ sendThrows: true }).deps), "failed");
    const broken = fakes({ offeringFails: true });
    assert.equal(await welcomeAccessGrant(input, broken.deps), "failed");
    assert.equal(broken.calls.length, 0);
  });
});
