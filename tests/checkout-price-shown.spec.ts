/**
 * POST /p/<slug>/checkout never sends a buyer to pay more than the page showed: when a code or an
 * automatic discount ran out in between, they come back to the page, which says so and has the price
 * as it is now. The limits are counted with the payments since the last deploy, read once.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const LIVE = { paid: new Map(), back: new Set() };
const state = vi.hoisted(() => ({
  /** The codes that work now, and the price now. */
  working: ["A-CODE", "B-CODE"],
  totalMinor: 24000,
  applied: [] as { id: string; label: string; savedMinor: number }[],
  reads: [] as unknown[][],
  marks: [] as unknown[][],
  used: [] as unknown[],
  released: [] as string[],
  created: 0,
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "user_a" }), clerkClient: async () => ({ users: { getUser: async () => { throw new Error("no clerk"); } } }) }));
vi.mock("@/lib/authz", () => ({ canAccessOfferingNow: async () => false, getCurrentUserEmail: async () => "pat@example.com", viewAsFor: async () => null }));
vi.mock("@/lib/checkout", () => ({ buildCheckoutSessionParams: () => ({}), recentPaymentFor: async () => false }));
vi.mock("@/lib/discount-live-uses", () => ({
  liveUses: async (...args: unknown[]) => (state.reads.push(args), LIVE),
  markUse: async (...args: unknown[]) => void state.marks.push(args),
}));
vi.mock("@/lib/discounts-load", () => ({
  quoteForBuyer: (_s: string, _o: unknown, _e: string, codes: string[], _n: number, _x: unknown, _c: unknown, live: unknown) => {
    state.used.push(live);
    return { listMinor: 48000, totalMinor: state.totalMinor, applied: state.applied, invalidCodes: codes.filter((c) => !state.working.includes(c)) };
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
    checkout: { sessions: { create: async () => (state.created++, { url: "https://checkout.stripe.test/s" }) } },
  }),
}));
vi.mock("@/lib/credit-reserve", () => ({
  creditReserver: () => async () => true,
  quoteWithFreeCredit: async (quoteFor: (e: ReadonlySet<string>) => unknown) => ({ quote: quoteFor(new Set()), heldElsewhere: false }),
  releaseCredit: async (id: string) => void state.released.push(id),
}));
vi.mock("@/lib/referral-profile", () => ({ loadReferralSettings: () => ({}), referralDiscountRule: () => null, referrerForPurchase: async () => null, syncReferralProfile: async () => ({}) }));
vi.mock("@/lib/code-throttle", () => ({ mayTryCodes: async () => true, codesWorked: async () => undefined, noteWrongCodes: async () => undefined }));
vi.mock("@/lib/checkout-throttle", () => ({ checkoutThrottle: async () => ({ result: "ok" }), releaseCheckoutSlot: async () => undefined }));
vi.mock("@/lib/credit-welcome", () => ({ welcomeCreditEnrollment: async () => undefined }));
vi.mock("@/lib/zoom-join", () => ({ recordZoomPayment: async () => undefined }));

import { POST } from "@/app/p/[offeringSlug]/checkout/route";
import { EnrollmentSection, type ViewerPrice } from "@/components/offering/EnrollmentSection";

const STRIPE = "https://checkout.stripe.test/s";
const press = async (form: [string, string][]) => {
  const req = new NextRequest("https://site.example/p/course/checkout", { method: "POST", body: new URLSearchParams(form) });
  return (await POST(req, { params: Promise.resolve({ offeringSlug: "course" }) })).headers.get("location");
};
const page = (problem?: string, price?: Partial<ViewerPrice>) =>
  renderToStaticMarkup(
    createElement(EnrollmentSection, {
      offeringSlug: "course",
      enrollment: { status: "open", amount: 480, price: "$480" } as never,
      checkoutProblem: problem,
      viewer: { signedIn: true, enrolled: false, paymentsReady: true, price: { list: "$480", total: "$240", totalMinor: 24000, lines: [], codes: [], invalidCodes: [], ...price } },
    })
  );

beforeEach(() => {
  Object.assign(state, { working: ["A-CODE", "B-CODE"], totalMinor: 24000, applied: [], reads: [], marks: [], used: [], released: [], created: 0 });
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

  it("an automatic discount that ran out: back to the page with the price as it is, the credit free again", async () => {
    Object.assign(state, { totalMinor: 40000, applied: [{ id: "credit-abcdefghijkl", label: "Your credit", savedMinor: 8000 }] });
    expect(await press([["codes", "A-CODE"], ["shown", "24000"]])).toBe("https://site.example/p/course?checkout=price-changed&code=A-CODE&via=apply");
    expect(state.created).toBe(0);
    expect(state.released).toEqual(["credit-abcdefghijkl"]);
    expect(page("price-changed")).toContain("Nothing was charged");
  });

  it("the form's price never decides the amount: a missing or unreadable one is ignored", async () => {
    for (const shown of ["", "-1", "1e9", "abc"]) expect(await press([["shown", shown]])).toBe(STRIPE);
    expect(await press([["codes", "A-CODE"]])).toBe(STRIPE);
  });
});

it("an enrollment paid with a credit counts its other discounts at once", async () => {
  Object.assign(state, { totalMinor: 0, applied: [{ id: "few", label: "Few", savedMinor: 4800 }, { id: "credit-abcdefghijkl", label: "Your credit", savedMinor: 43200 }] });
  expect(await press([["shown", "0"]])).toBe("https://site.example/p/course/thanks?status=enrolled");
  expect(state.marks).toEqual([["acme", { checkout: "credit-abcdefghijkl", email: "pat@example.com", discounts: ["few", "credit-abcdefghijkl"] }]]);
});
