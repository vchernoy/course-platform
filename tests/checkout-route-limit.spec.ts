/**
 * POST /p/<slug>/checkout: a Checkout Session per try, at most CHECKOUTS_PER_WINDOW for one user in
 * the window (lib/checkout-throttle.ts); a failed try gives its slot back; a failing store refuses.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  tries: new Map<string, Set<string>>(),
  redisFails: false,
  stripeFails: false,
  created: 0,
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "user_a" }), clerkClient: async () => ({ users: { getUser: async () => { throw new Error("no clerk"); } } }) }));
vi.mock("@/lib/authz", () => ({ canAccessOfferingNow: async () => false, getCurrentPerson: async () => ({ email: "pat@example.com", emails: ["pat@example.com"] }), viewAsFor: async () => null }));
vi.mock("@/lib/checkout", () => ({ buildCheckoutSessionParams: () => ({}), recentPaymentFor: async () => false }));
vi.mock("@/lib/discounts-load", () => ({ quoteForBuyer: () => ({ totalMinor: 4800, applied: [], invalidCodes: [] }) }));
vi.mock("@/lib/discount-live-uses", () => ({ liveUses: async () => undefined, markUse: async () => undefined }));
vi.mock("@/lib/content-roots", () => ({ customerOfOffering: () => "acme" }));
vi.mock("@/lib/offerings", () => ({
  isPublicOfferingLanding: () => true,
  loadOffering: () => ({ title: "Course", enrollment: { status: "open", amount: 48 } }),
}));
vi.mock("@/lib/enrollment-writer", () => ({ enrollmentsWritable: () => true, writeCreditEnrollment: async () => "ok" }));
vi.mock("@/lib/stripe", () => ({
  stripeCheckoutConfigured: () => true,
  stripeWebhookSecret: () => "whsec_x",
  stripeClient: () => ({
    paymentIntents: { search: async () => ({ data: [] }) },
    checkout: {
      sessions: {
        create: async () => {
          if (state.stripeFails) throw new Error("stripe down");
          state.created++;
          return { url: "https://checkout.stripe.test/s" };
        },
      },
    },
  }),
}));
vi.mock("@/lib/credit-reserve", () => ({
  creditReserver: () => null,
  quoteWithFreeCredit: async (quoteFor: (e: ReadonlySet<string>) => unknown) => ({ quote: quoteFor(new Set()), heldElsewhere: false }),
  releaseCredit: async () => undefined,
}));
vi.mock("@/lib/referral-profile", () => ({
  loadReferralSettings: () => ({}),
  referralDiscountRule: () => null,
  referrerForPurchase: async () => null,
  syncReferralProfile: async () => ({}),
}));
vi.mock("@/lib/code-throttle", () => ({ mayTryCodes: async () => true, codesWorked: async () => undefined }));
vi.mock("@/lib/credit-welcome", () => ({ welcomeCreditEnrollment: async () => undefined }));
vi.mock("@/lib/zoom-join", () => ({ recordZoomPayment: async () => undefined }));
vi.mock("@/lib/redis-env", () => ({
  redisFromEnv: () => ({
    eval: async (script: string, keys: string[], args: string[]) => {
      if (state.redisFails) throw new Error("redis down");
      const k = keys[0]!;
      if (script.includes("SADD")) return state.tries.set(k, (state.tries.get(k) ?? new Set()).add(args[1]!)).get(k)!.size;
      return Number(state.tries.get(k)?.delete(args[0]!) ?? false);
    },
  }),
}));

import { POST } from "@/app/p/[offeringSlug]/checkout/route";
import { CHECKOUTS_PER_WINDOW } from "@/lib/checkout-throttle";

const press = async () => {
  const req = new NextRequest("https://site.example/p/course/checkout", { method: "POST", body: new URLSearchParams({ x: "1" }) });
  const res = await POST(req, { params: Promise.resolve({ offeringSlug: "course" }) });
  return res.headers.get("location") ?? "";
};

beforeEach(() => {
  state.tries.clear();
  state.redisFails = false;
  state.stripeFails = false;
  state.created = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("checkout limit per user", () => {
  it("a few presses of Pay in a row all reach Stripe", async () => {
    for (let i = 0; i < 4; i++) expect(await press()).toBe("https://checkout.stripe.test/s");
    expect(state.created).toBe(4);
  });

  it("past the limit: back to the page with a message, no more sessions", async () => {
    for (let i = 0; i < CHECKOUTS_PER_WINDOW; i++) expect(await press()).toBe("https://checkout.stripe.test/s");
    expect(await press()).toBe("https://site.example/p/course?checkout=rate-limit");
    expect(state.created).toBe(CHECKOUTS_PER_WINDOW);
  });

  it("a try Stripe refused doesn't use a slot", async () => {
    state.stripeFails = true;
    for (let i = 0; i < CHECKOUTS_PER_WINDOW + 3; i++) expect(await press()).toBe("https://site.example/p/course?checkout=unavailable");
    state.stripeFails = false;
    expect(await press()).toBe("https://checkout.stripe.test/s");
  });

  it("Redis configured but failing: no checkout is started", async () => {
    state.redisFails = true;
    expect(await press()).toBe("https://site.example/p/course?checkout=unavailable");
    expect(state.created).toBe(0);
  });
});

describe("the page says why", () => {
  it("shows a message for the limit", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { EnrollmentSection } = await import("@/components/offering/EnrollmentSection");
    const enrollment = { status: "open", paymentUrl: "https://pay.example.com/x", price: "$480" } as never;
    expect(renderToStaticMarkup(createElement(EnrollmentSection, { offeringSlug: "c", enrollment, checkoutProblem: "rate-limit" }))).toContain("Too many checkout attempts");
  });
});
