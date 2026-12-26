/**
 * Limits of discounts count a payment as soon as it is recorded, not from the next deploy
 * (lib/discount-live-uses.ts), and never twice. The real rules, records and webhook handler, with a
 * small in-memory Redis.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it, mock } from "node:test";
import type Stripe from "stripe";
import { handleStripeEvent, type WebhookDeps } from "../lib/checkout";
import { liveUses, liveUseStore, MARK_DAYS, markUse, markUseBack, type LiveUseStore } from "../lib/discount-live-uses";
import { discountUses, quoteForBuyer } from "../lib/discounts-load";
import { writeCreditEnrollment, writeDisputeRecord, writeEnrollmentRecord, writeRefundRecord } from "../lib/enrollment-writer";
import type { EnrollmentRecord, RefundRecord } from "../lib/enrollment-records";
import { loadOffering } from "../lib/offerings";

const NOW = Date.parse("2027-03-10T10:00:00.000Z");
const DAY = 86_400_000;
const S1 = "cs_test_aaaaaaaaaaaa";
const S2 = "cs_test_bbbbbbbbbbbb";

/** The one sorted set per key that the module uses. */
class FakeStore implements LiveUseStore {
  sets = new Map<string, Map<string, number>>();
  ttl = new Map<string, number>();
  calls = 0;
  down = false;
  async eval(_script: string, [key]: string[], [score, member, oldest, seconds]: string[]) {
    this.calls++;
    if (this.down) throw new Error('ERR busy, command was: ["EVAL","ann@x.com"]');
    const set = this.sets.get(key!) ?? new Map<string, number>();
    this.sets.set(key!, set.set(member!, Number(score)));
    for (const [m, s] of set) if (s < Number(oldest)) set.delete(m);
    this.ttl.set(key!, Number(seconds));
    return 1;
  }
  async zrange(key: string, min: number) {
    this.calls++;
    if (this.down) throw new Error("redis down");
    return [...(this.sets.get(key) ?? [])].filter(([, s]) => s >= min).map(([m]) => m);
  }
}

const DISCOUNTS = `discounts:
  - { id: last, code: LASTONE, percent: 50, maxUses: 1 }
  - { id: few, code: FEWUSES, percent: 10, maxUses: 3 }
  - { id: once, percent: 20, maxUsesPerUser: 1, offerings: [d] }
  - { id: free, code: NOLIMIT, percent: 5 }
`;

describe("discount uses count at once", () => {
  const cwd = process.cwd();
  let tmp: string;
  let store: FakeStore;
  let errors: string[];
  const put = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true });
    fs.writeFileSync(path.join(tmp, file), body);
  };
  before(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "live-uses-")));
    process.chdir(tmp);
  });
  after(() => {
    process.chdir(cwd);
    fs.rmSync(tmp, { recursive: true, force: true });
    mock.restoreAll();
  });
  beforeEach(() => {
    mock.restoreAll();
    errors = [];
    mock.method(console, "error", (m: string) => void errors.push(m));
    store = new FakeStore();
    for (const c of ["acme", "beta"]) fs.rmSync(path.join(tmp, c), { recursive: true, force: true });
    put("config/sources.yaml", ["acme", "beta"].map((c) => `  - id: ${c}\n    sources:\n      - dir: ${c}\n        enrollments: true\n`).reduce((a, b) => a + b, "customers:\n"));
    for (const [customer, slug] of [["acme", "c"], ["acme", "d"], ["beta", "e"]]) {
      put(`${customer}/content/offerings/${slug}/offering.yaml`, `title: ${slug}\nformat: course\nenrollment:\n  status: open\n  amount: 480\nmodules:\n  - slug: m\n    title: M\n    lessons:\n      - slug: l\n        title: L\n`);
      put(`${customer}/content/offerings/${slug}/m/l.mdx`, "Hi\n");
      put(`${customer}/config/discounts.yaml`, DISCOUNTS);
    }
  });

  const opts = (now = NOW) => ({ store, now });
  const paidEvent = (session: string, email: string, discounts: string, offering = "c", customer = "acme") =>
    ({
      id: "evt_1", type: "checkout.session.completed", created: NOW / 1000, livemode: false,
      data: { object: { id: session, payment_status: "paid", amount_total: 24000, currency: "usd", metadata: { source: "course-platform", offering, customer, user_id: "user_ANN00000001", email, access_course: "unlimited", list_amount: "48000", discounts } } },
    }) as unknown as Stripe.Event;
  const refundEvent = () => ({ id: "evt_2", type: "charge.refunded", created: NOW / 1000 + 60, data: { object: { id: "ch_1", amount: 24000, amount_refunded: 24000, refunded: true, currency: "usd", payment_intent: "pi_1" } } }) as unknown as Stripe.Event;

  // What the webhook wrote, kept aside until "the next deploy" puts the files in place.
  let records: EnrollmentRecord[];
  let refunds: RefundRecord[];
  let order: string[];
  beforeEach(() => ((records = []), (refunds = []), (order = [])));
  const deploy = async () => {
    for (const r of records) await writeEnrollmentRecord("acme", r);
    for (const r of refunds) await writeRefundRecord("acme", r);
  };
  const deps = (paid?: Stripe.Event): WebhookDeps => ({
    loadOffering,
    customerOfOffering: (slug) => (slug === "e" ? "beta" : "acme"),
    writeRecord: async (_c, r) => {
      order.push("record");
      if (records.some((x) => x.stripeSession === r.stripeSession)) return "exists";
      records.push(r);
      return "created";
    },
    writeRefund: async (_c, r) => {
      order.push("refund");
      refunds.push(r);
      return "created";
    },
    findCheckoutSession: async () => paid!.data.object as Stripe.Checkout.Session,
    markUse: async (c, u) => (order.push("mark"), markUse(c, u, opts())),
    markUseBack: async (c, u) => (order.push("mark back"), markUseBack(c, u, opts())),
  });
  const pay = (session: string, email: string, discounts: string, offering?: string, customer?: string) => {
    const event = paidEvent(session, email, discounts, offering, customer);
    return handleStripeEvent(event, deps());
  };
  const price = async (codes: string[], email = "bob@x.com", slug = "c", now = NOW) =>
    quoteForBuyer(slug, loadOffering(slug), email, codes, now, [], new Set(), await liveUses(slug === "e" ? "beta" : "acme", slug, codes, opts(now)))!;
  const used = async (id: string, now = NOW) => discountUses("acme", await liveUses("acme", "c", undefined, opts(now))).usesById.get(id) ?? 0;

  it("the last use is gone right after the payment, before any deploy; the record comes first", async () => {
    assert.equal((await price(["LASTONE"])).totalMinor, 24000);
    await pay(S1, "ann@x.com", "last");
    assert.deepEqual(order, ["record", "mark"]);
    const q = await price(["LASTONE"]);
    assert.deepEqual([q.totalMinor, q.invalidCodes], [48000, ["LASTONE"]]);
  });

  it("counts a payment once: a retry, the deploy, a retry after the deploy, and the mark's end", async () => {
    await pay(S1, "ann@x.com", "few");
    await pay(S1, "ann@x.com", "few");
    assert.equal(await used("few"), 1);
    await deploy();
    assert.equal(await used("few"), 1);
    await pay(S1, "ann@x.com", "few");
    assert.equal(await used("few"), 1);
    assert.equal(await used("few", NOW + (MARK_DAYS + 1) * DAY), 1);
  });

  it("a mark lasts its days, then ends by itself; a new one drops the old ones", async () => {
    await markUse("acme", { checkout: S1, email: "ann@x.com", discounts: ["few"] }, opts());
    assert.equal(await used("few", NOW + MARK_DAYS * DAY), 1);
    assert.equal(await used("few", NOW + MARK_DAYS * DAY + 1), 0);
    await markUse("acme", { checkout: S2, email: "bob@x.com", discounts: ["few"] }, opts(NOW + 4 * DAY));
    const [key, set] = [...store.sets][0]!;
    assert.equal(set.size, 1);
    assert.equal(store.ttl.get(key), MARK_DAYS * 86_400);
  });

  it("two payments at the same moment both count", async () => {
    await Promise.all([pay(S1, "ann@x.com", "few,last"), pay(S2, "bob@x.com", "few")]);
    assert.deepEqual([await used("few"), await used("last")], [2, 1]);
  });

  it("a full refund gives the use back at once: before and after the payment's deploy, in any order of events", async () => {
    const paid = paidEvent(S1, "ann@x.com", "last");
    await pay(S1, "ann@x.com", "last");
    await handleStripeEvent(refundEvent(), deps(paid));
    assert.deepEqual(order.slice(-2), ["refund", "mark back"]);
    assert.equal((await price(["LASTONE"])).totalMinor, 24000);
    // The payment's event once more, late.
    await pay(S1, "ann@x.com", "last");
    assert.equal(await used("last"), 0);
    // Only the payment is deployed, then the refund too.
    const both = refunds;
    refunds = [];
    await deploy();
    assert.equal(await used("last"), 0);
    refunds = both;
    await deploy();
    assert.equal(await used("last"), 0);
    // The payment's mark without the refund's: the deployed refund decides.
    store.sets.clear();
    await markUse("acme", { checkout: S1, email: "ann@x.com", discounts: ["last"] }, opts());
    assert.equal(await used("last"), 0);
  });

  it("a dispute counts as in the deployed records: open keeps the use, lost gives it back", async () => {
    await pay(S1, "ann@x.com", "last");
    await deploy();
    const dispute = { dispute: "dp_1", stripeSession: S1, offering: "c", at: new Date(NOW).toISOString(), source: "stripe" as const };
    await writeDisputeRecord("acme", { ...dispute, state: "open" });
    assert.equal(await used("last"), 1);
    await writeDisputeRecord("acme", { ...dispute, state: "lost" });
    assert.equal(await used("last"), 0);
  });

  it("the limit per person follows the email, however it is written, and stores no email", async () => {
    assert.equal((await price([], "ann@x.com", "d")).totalMinor, 38400);
    await pay(S1, " Ann@X.com ", "once", "d");
    assert.equal((await price([], "ANN@x.com", "d")).totalMinor, 48000);
    assert.equal((await price([], "bob@x.com", "d")).totalMinor, 38400);
    await deploy();
    assert.equal(discountUses("acme", await liveUses("acme", "d", [], opts()), "ann@x.com").usesByIdAndEmail.get("once|ann@x.com"), 1);
    assert.doesNotMatch(JSON.stringify([...store.sets].map(([k, s]) => [k, ...s.keys()])), /ann|@/i);
  });

  it("an enrollment paid with a credit marks its other discounts, once with its record", async () => {
    const creditId = "credit-abcdefghijkl";
    await markUse("acme", { checkout: creditId, email: "ann@x.com", discounts: ["few", creditId] }, opts());
    assert.equal(await used("few"), 1);
    await writeCreditEnrollment("acme", { creditId, email: "ann@x.com", offering: "c", enrolledAt: new Date(NOW).toISOString(), discounts: ["few"], source: "credit" });
    assert.equal(await used("few"), 1);
  });

  it("another customer's discount with the same id and code counts apart, and so do test and live payments", async () => {
    await pay(S1, "ann@x.com", "last");
    assert.equal((await price(["LASTONE"], "bob@x.com", "e")).totalMinor, 24000);
    const before = process.env.STRIPE_SECRET_KEY;
    try {
      process.env.STRIPE_SECRET_KEY = "rk_live_x";
      assert.equal(await used("last"), 0);
    } finally {
      if (before === undefined) delete process.env.STRIPE_SECRET_KEY;
      else process.env.STRIPE_SECRET_KEY = before;
    }
  });

  it("no limit in play: no Redis call; several limited discounts: one read", async () => {
    await pay(S1, "ann@x.com", "free,referral,credit-abcdefghijkl");
    await price([]);
    await price(["NOLIMIT", "UNKNOWN"]);
    await handleStripeEvent(refundEvent(), deps(paidEvent(S1, "ann@x.com", "free")));
    assert.equal(store.calls, 0);
    await price(["LASTONE", "fewuses"], "bob@x.com", "d");
    assert.equal(store.calls, 1);
  });

  it("Redis failing: the payment is recorded, deployed records count, and the log has nothing personal", async () => {
    store.down = true;
    assert.equal((await pay(S1, "ann@x.com", "last")).result, "recorded");
    assert.equal((await price(["LASTONE"])).totalMinor, 24000);
    await deploy();
    assert.equal((await price(["LASTONE"])).totalMinor, 48000);
    assert.equal(errors.length, 3);
    assert.doesNotMatch(errors.join("\n"), /@|command/);
  });

  it("failed discount-use marks and reads use the shared redacted diagnostic", async () => {
    const broken: LiveUseStore = {
      eval: async () => Promise.reject(Object.assign(new Error("Command failed: ERR student@example.com private-state"), { name: "UpstashError" })),
      zrange: async () => Promise.reject(Object.assign(new Error("Unable to parse response body: student@example.com private-state"), { name: "UpstashJSONParseError" })),
    };
    const use = { checkout: S1, email: "ann@x.com", discounts: ["last"] };
    await markUse("acme", use, { store: broken });
    await markUseBack("acme", use, { store: broken });
    const fallback = await liveUses("acme", "c", ["LASTONE"], { store: broken });
    assert.equal(fallback.paid.size, 0);
    assert.equal(fallback.back.size, 0);
    assert.deepEqual(errors, [
      `[discount-uses] ${S1}: not marked, it counts after the next deploy: UpstashError: Redis command failed`,
      `[discount-uses] ${S1}: not marked, it counts after the next deploy: UpstashError: Redis command failed`,
      "[discount-uses] acme: not readable, counting deployed records only: UpstashJSONParseError: Unable to parse response body",
    ]);
  });

  it("Redis not answering holds nothing up for long", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const silent: LiveUseStore = { eval: () => new Promise(() => undefined), zrange: () => new Promise(() => undefined) };
      const done = Promise.all([markUse("acme", { checkout: S1, email: "ann@x.com", discounts: ["last"] }, { store: silent }), liveUses("acme", "c", ["LASTONE"], { store: silent })]);
      await Promise.resolve();
      mock.timers.tick(1500);
      assert.equal((await done)[1].paid.size, 0);
      assert.equal(errors.length, 2);
    } finally {
      mock.timers.reset();
    }
  });

  it("a mark that throws never fails the webhook", async () => {
    const out = await handleStripeEvent(paidEvent(S1, "ann@x.com", "last"), { ...deps(), markUse: async () => Promise.reject(new Error("ann@x.com")) });
    assert.equal(out.result, "recorded");
    assert.doesNotMatch(errors.join("\n"), /ann@/);
  });

  it("no Redis without its variables, in a Preview with Production's, or with a bad address", () => {
    const url = { KV_REST_API_URL: "https://db.example.com", KV_REST_API_TOKEN: "t" };
    mock.method(console, "warn", () => undefined);
    assert.equal(liveUseStore({}), null);
    assert.equal(liveUseStore({ ...url, VERCEL_ENV: "preview" }), null);
    assert.ok(liveUseStore({ ...url, VERCEL_ENV: "production" }));
    assert.equal(liveUseStore({ ...url, KV_REST_API_URL: "not an address" }), null);
  });
});
