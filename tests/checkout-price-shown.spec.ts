/**
 * POST /p/<slug>/checkout never sends a buyer to pay more than the page showed: when a code or an
 * automatic discount ran out in between, they come back to the page, which says so and has the price
 * as it is now. The limits are counted with the payments since the last deploy, read once. The hold on a
 * credit (lib/credit-reserve.ts) is the real one, with the real Redis client talking to an in-memory Redis.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const LIVE = { paid: new Map(), back: new Set() };
const state = vi.hoisted(() => ({
  /** The codes that work now, and the price now. */
  working: ["A-CODE", "B-CODE"],
  totalMinor: 24000,
  applied: [] as { id: string; label: string; savedMinor: number }[],
  reads: [] as unknown[][],
  marks: [] as unknown[][],
  used: [] as unknown[],
  created: 0,
  stripeFails: false,
  slot: "ok",
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "user_a" }), clerkClient: async () => ({ users: { getUser: async () => { throw new Error("no clerk"); } } }) }));
vi.mock("@/lib/authz", () => ({ canAccessOfferingNow: async () => false, getCurrentPerson: async () => ({ email: "pat@example.com", emails: ["pat@example.com"] }), viewAsFor: async () => null }));
vi.mock("@/lib/checkout", () => ({ buildCheckoutSessionParams: () => ({}), recentPaymentFor: async () => false }));
vi.mock("@/lib/discount-live-uses", () => ({
  liveUses: async (...args: unknown[]) => (state.reads.push(args), LIVE),
  markUse: async (...args: unknown[]) => void state.marks.push(args),
}));
vi.mock("@/lib/discounts-load", () => ({
  quoteForBuyer: (_s: string, _o: unknown, _e: string, codes: string[], _n: number, _x: unknown, excluded: ReadonlySet<string>, live: unknown) => {
    state.used.push(live);
    const without = state.applied.filter((a) => excluded.has(a.id)).reduce((sum, a) => sum + a.savedMinor, 0);
    return { listMinor: 48000, totalMinor: state.totalMinor + without, applied: state.applied.filter((a) => !excluded.has(a.id)), invalidCodes: codes.filter((c) => !state.working.includes(c)) };
  },
}));
vi.mock("@/lib/content-roots", () => ({ customerOfOffering: () => "acme" }));
vi.mock("@/lib/offerings", () => ({ isPublicOfferingLanding: () => true, loadOffering: () => ({ title: "Course", enrollment: { status: "open", amount: 480 } }) }));
vi.mock("@/lib/enrollment-writer", () => ({ enrollmentsWritable: () => true, writeCreditEnrollment: async () => "created" }));
vi.mock("@/lib/stripe", () => ({
  stripeCheckoutConfigured: () => true,
  stripeWebhookSecret: () => "whsec_x",
  stripeClient: () => ({
    paymentIntents: { search: async () => ({ data: [] }) },
    checkout: { sessions: { create: async () => {
      if (state.stripeFails) throw new Error("stripe down");
      state.created++;
      return { url: "https://checkout.stripe.test/s" };
    } } },
  }),
}));
vi.mock("@/lib/referral-profile", () => ({ loadReferralSettings: () => ({}), referralDiscountRule: () => null, referrerForPurchase: async () => null, syncReferralProfile: async () => ({}) }));
vi.mock("@/lib/code-throttle", () => ({ mayTryCodes: async () => true, codesWorked: async () => undefined, noteWrongCodes: async () => undefined }));
vi.mock("@/lib/checkout-throttle", () => ({ checkoutThrottle: async () => ({ result: state.slot }), releaseCheckoutSlot: async () => undefined }));
vi.mock("@/lib/credit-welcome", () => ({ welcomeCreditEnrollment: async () => undefined }));
vi.mock("@/lib/zoom-join", () => ({ recordZoomPayment: async () => undefined }));

import { POST } from "@/app/p/[offeringSlug]/checkout/route";
import { EnrollmentSection, type EnrollmentViewer, type ViewerPrice } from "@/components/offering/EnrollmentSection";
import { NEWS_COOKIE } from "@/lib/checkout-return";

/** Upstash's REST API with the commands the credit's hold uses. `silent`: it does them but never answers. */
const redis = { keys: new Map<string, string>(), silent: false };
function run([command, ...args]: string[]): unknown {
  const { keys } = redis;
  if (command === "set") return keys.has(args[0]!) ? null : (keys.set(args[0]!, args[1]!), "OK"); // SET … NX EX
  if (command !== "eval") throw new Error(`not in this fake: ${command}`);
  const [script, , hold, renewed, holder] = args as [string, string, string, string, string];
  if (keys.get(hold) !== holder) return 0;
  if (script.includes("EXPIRE")) return keys.set(renewed, "1"), 1;
  return script.includes("EXISTS") && keys.has(renewed) ? 0 : Number(keys.delete(hold));
}
const upstash = async (_url: unknown, init?: RequestInit) => {
  // The client sends its commands in pipelines.
  const results = (JSON.parse(String(init!.body)) as unknown[][]).map((c) => ({ result: run(c.map(String)) }));
  if (!redis.silent) return Response.json(results);
  return new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
};

const STRIPE = "https://checkout.stripe.test/s";
const post = (form: [string, string][], offeringSlug = "course") => {
  const req = new NextRequest(`https://site.example/p/${offeringSlug}/checkout`, { method: "POST", body: new URLSearchParams(form) });
  return POST(req, { params: Promise.resolve({ offeringSlug }) });
};
const press = async (form: [string, string][], offeringSlug?: string) => (await post(form, offeringSlug)).headers.get("location");
const page = (problem?: string, price?: Partial<ViewerPrice>, viewer?: Partial<EnrollmentViewer>) =>
  renderToStaticMarkup(
    createElement(EnrollmentSection, {
      offeringSlug: "course",
      enrollment: { status: "open", amount: 480, price: "$480" } as never,
      checkoutProblem: problem,
      viewer: { signedIn: true, enrolled: false, paymentsReady: true, price: { list: "$480", total: "$240", totalMinor: 24000, lines: [], codes: [], invalidCodes: [], ...price }, ...viewer },
    })
  );

beforeEach(() => {
  Object.assign(state, { working: ["A-CODE", "B-CODE"], totalMinor: 24000, applied: [], reads: [], marks: [], used: [], created: 0, stripeFails: false, slot: "ok" });
  redis.keys.clear();
  redis.silent = false;
  vi.stubEnv("KV_REST_API_URL", "https://redis.example");
  vi.stubEnv("KV_REST_API_TOKEN", "t");
  vi.stubGlobal("fetch", upstash);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the price shown and the price asked", () => {
  it("the form carries the price it shows", () => {
    expect(page()).toContain('<input type="hidden" name="shown" value="24000"/>');
  });

  it("the same or a lower price goes on to Stripe, with one read of the live uses for every quote", async () => {
    expect(await press([["codes", "A-CODE"], ["shown", "24000"]])).toBe(STRIPE);
    expect(await press([["shown", "30000"]])).toBe(STRIPE);
    expect(state.reads).toEqual([["acme", "course", ["A-CODE"]], ["acme", "course", []]]);
    expect(state.used.every((u) => u === LIVE)).toBe(true);
  });

  it("a code that ran out: back to the page, the other code still applied, no Stripe page", async () => {
    state.working = ["B-CODE"];
    expect(await press([["codes", "A-CODE"], ["codes", "B-CODE"], ["shown", "24000"]])).toBe("https://site.example/p/course?checkout=code-ended&code=B-CODE&via=apply");
    expect(await press([["codes", "A-CODE"], ["shown", "24000"]])).toBe("https://site.example/p/course?checkout=code-ended");
    expect(state.created).toBe(0);
    expect(page("code-ended")).toContain("A discount code stopped working");
  });

  it("an automatic discount that ran out: back to the page with the price as it is", async () => {
    state.totalMinor = 40000;
    expect(await press([["codes", "A-CODE"], ["shown", "24000"]])).toBe("https://site.example/p/course?checkout=price-changed&code=A-CODE&via=apply");
    expect(state.created).toBe(0);
    expect(page("price-changed")).toContain("Nothing was charged");
  });

  it("the form's price never decides the amount: a missing or unreadable one is ignored", async () => {
    for (const shown of ["", "-1", "1e9", "abc"]) expect(await press([["shown", shown]])).toBe(STRIPE);
    expect(await press([["codes", "A-CODE"]])).toBe(STRIPE);
  });

  it("the news box stays ticked on both returns, only for the buyer who ticked it, and not by the address", async () => {
    const returns: [string, [string, string][]][] = [
      ["price-changed", [["shown", "20000"]]],
      ["code-ended", [["codes", "OLD-CODE"]]],
    ];
    for (const [reason, form] of returns) {
      const ticked = await post([...form, ["news", "1"]]);
      expect(ticked.headers.get("location")).toBe(`https://site.example/p/course?checkout=${reason}`);
      expect(ticked.headers.get("set-cookie")).toMatch(new RegExp(`^${NEWS_COOKIE}=user_a; Path=/p/course; .*Max-Age=600; Secure; HttpOnly`));
      // Not ticked (any more): an earlier try's cookie goes too.
      expect((await post(form)).headers.get("set-cookie")).toMatch(new RegExp(`^${NEWS_COOKIE}=; .*Max-Age=0`));
    }
    expect(page("price-changed", {}, { newsletter: true })).not.toContain("checked");
    expect(page("price-changed", {}, { newsletter: true, newsTicked: true })).toMatch(/name="news"[^>]* checked/);
  });
});

describe("a remembered news tick (#408)", () => {
  const CLEARED = new RegExp(`${NEWS_COOKIE}=; Path=/p/course; .*Max-Age=0`);
  const resend = (form: [string, string][]) => {
    const req = new NextRequest("https://site.example/p/course/checkout", { method: "POST", body: new URLSearchParams(form), headers: { cookie: `${NEWS_COOKIE}=user_a` } });
    return POST(req, { params: Promise.resolve({ offeringSlug: "course" }) });
  };

  it("goes on the way to Stripe and on every other answer that doesn't set it again", async () => {
    const toStripe = await resend([["shown", "24000"]]);
    expect(toStripe.headers.get("location")).toBe(STRIPE);
    expect(toStripe.headers.get("set-cookie")).toMatch(CLEARED);
    state.stripeFails = true;
    expect((await resend([["shown", "24000"]])).headers.get("set-cookie")).toMatch(CLEARED);
    state.slot = "limit";
    expect((await resend([["shown", "24000"]])).headers.get("set-cookie")).toMatch(CLEARED);
  });

  it("stays on a return that keeps the box ticked", async () => {
    const back = await resend([["shown", "20000"], ["news", "1"]]);
    expect(back.headers.get("set-cookie")).toMatch(new RegExp(`^${NEWS_COOKIE}=user_a; .*Max-Age=600`));
  });

  it("no cookie header without a remembered tick", async () => {
    expect((await post([["shown", "24000"]])).headers.get("set-cookie")).toBeNull();
  });
});

describe("the hold on a credit when checkout doesn't end on Stripe's page", () => {
  const CREDIT = "credit-abcdefghijkl";
  const OTHER = "https://site.example/p/other?checkout=credit-used";
  const PAY: [string, string][] = [["shown", "24000"]];
  /** The ways this checkout can fail after the credit is held, and what the buyer sees. */
  const failures: [string, Partial<typeof state>][] = [
    ["price-changed", { totalMinor: 40000 }],
    ["rate-limit", { slot: "limit" }],
    ["unavailable", { stripeFails: true }],
  ];
  const works = { totalMinor: 24000, slot: "ok", stripeFails: false };
  beforeEach(() => {
    state.applied = [{ id: CREDIT, label: "Your credit", savedMinor: 8000 }];
  });

  it.each(failures)("%s after an earlier try opened Stripe's page: the credit stays with that page", async (reason, broken) => {
    expect(await press(PAY)).toBe(STRIPE);
    Object.assign(state, broken);
    expect(await press(PAY)).toBe(`https://site.example/p/course?checkout=${reason}`);
    expect(await press(PAY)).toBe(`https://site.example/p/course?checkout=${reason}`);
    Object.assign(state, works);
    expect(await press([], "other")).toBe(OTHER);
    // The same course can still be paid for with it.
    expect(await press(PAY)).toBe(STRIPE);
  });

  it.each(failures)("%s on the first try: the credit is free for another course", async (reason, broken) => {
    Object.assign(state, broken);
    expect(await press(PAY)).toBe(`https://site.example/p/course?checkout=${reason}`);
    Object.assign(state, works);
    expect(await press([], "other")).toBe(STRIPE);
    expect(await press([])).toBe("https://site.example/p/course?checkout=credit-used");
  });

  it("Redis doesn't answer in time: no Stripe page, and the credit isn't free for another course", async () => {
    redis.silent = true;
    const start = Date.now();
    expect(await press(PAY)).toBe("https://site.example/p/course?checkout=unavailable");
    expect(Date.now() - start).toBeLessThan(3000);
    expect(state.created).toBe(0);
    redis.silent = false;
    expect(await press([], "other")).toBe(OTHER);
    expect(await press(PAY)).toBe(STRIPE);
  });
});

it("an enrollment paid with a credit counts its other discounts at once", async () => {
  Object.assign(state, { totalMinor: 0, applied: [{ id: "few", label: "Few", savedMinor: 4800 }, { id: "credit-abcdefghijkl", label: "Your credit", savedMinor: 43200 }] });
  expect(await press([["shown", "0"]])).toBe("https://site.example/p/course/thanks?status=enrolled");
  expect(state.marks).toEqual([["acme", { checkout: "credit-abcdefghijkl", email: "pat@example.com", discounts: ["few", "credit-abcdefghijkl"] }]]);
});
