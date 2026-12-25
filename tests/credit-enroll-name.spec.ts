/** Enrolling with a credit (POST /p/<slug>/checkout) keeps the name on the student's account next to the email (#400). */
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ name: undefined as string | undefined, written: [] as Record<string, unknown>[], welcomed: [] as Record<string, unknown>[] }));
const CREDIT = "credit-abcdefghijkl";

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: "user_a" }),
  clerkClient: async () => {
    throw new Error("Clerk down");
  },
}));
vi.mock("@/lib/authz", () => ({
  canAccessOfferingNow: async () => false,
  getCurrentPerson: async () => ({ email: "pat@example.com", emails: ["pat@example.com"], ...(state.name ? { name: state.name } : {}) }),
  viewAsFor: async () => null,
}));
vi.mock("@/lib/checkout", () => ({ buildCheckoutSessionParams: () => ({}), recentPaymentFor: async () => false }));
vi.mock("@/lib/discounts-load", () => ({ quoteForBuyer: () => ({ totalMinor: 0, applied: [{ id: "credit-abcdefghijkl" }], invalidCodes: [] }) }));
vi.mock("@/lib/discount-live-uses", () => ({ liveUses: async () => undefined, markUse: async () => undefined }));
vi.mock("@/lib/content-roots", () => ({ customerOfOffering: () => "acme" }));
vi.mock("@/lib/offerings", () => ({ isPublicOfferingLanding: () => true, loadOffering: () => ({ title: "Course", enrollment: { status: "open", amount: 48 } }) }));
vi.mock("@/lib/enrollment-writer", () => ({
  enrollmentsWritable: () => true,
  writeCreditEnrollment: async (_c: string, e: Record<string, unknown>) => (state.written.push(e), "created"),
}));
vi.mock("@/lib/stripe", () => ({ stripeCheckoutConfigured: () => true, stripeWebhookSecret: () => "whsec_x", stripeClient: () => ({ paymentIntents: { search: async () => ({ data: [] }) } }) }));
vi.mock("@/lib/credit-reserve", () => ({
  creditReserver: () => null,
  quoteWithFreeCredit: async (quoteFor: (e: ReadonlySet<string>) => unknown) => ({ quote: quoteFor(new Set()), heldElsewhere: false }),
  releaseCredit: async () => undefined,
}));
vi.mock("@/lib/referral-profile", () => ({ loadReferralSettings: () => ({}), referralDiscountRule: () => null, referrerForPurchase: async () => null, syncReferralProfile: async () => ({}) }));
vi.mock("@/lib/code-throttle", () => ({ mayTryCodes: async () => true, codesWorked: async () => undefined }));
vi.mock("@/lib/credit-welcome", () => ({ welcomeCreditEnrollment: async (i: Record<string, unknown>) => void state.welcomed.push(i) }));
vi.mock("@/lib/zoom-join", () => ({ recordZoomPayment: async () => undefined }));

import { POST } from "@/app/p/[offeringSlug]/checkout/route";
import { serializeCreditEnrollment, validateCreditEnrollment, type CreditEnrollment } from "@/lib/credits";

const enroll = async () => {
  const req = new NextRequest("https://site.example/p/course/checkout", { method: "POST", body: new URLSearchParams({ x: "1" }) });
  return (await POST(req, { params: Promise.resolve({ offeringSlug: "course" }) })).headers.get("location");
};

beforeEach(() => Object.assign(state, { name: undefined, written: [], welcomed: [] }));

it("writes the account's name on the enrollment and greets by it", async () => {
  state.name = 'Ann "Annie" Lee';
  expect(await enroll()).toBe("https://site.example/p/course/thanks?status=enrolled");
  expect(state.written[0]).toMatchObject({ creditId: CREDIT, email: "pat@example.com", name: 'Ann "Annie" Lee' });
  expect(state.welcomed[0]).toMatchObject({ name: 'Ann "Annie" Lee' });
  const { parse } = await import("yaml");
  const e = { ...(state.written[0] as CreditEnrollment), userId: "user_aaaaaaaaaaaa" };
  expect(validateCreditEnrollment(parse(serializeCreditEnrollment(e))).name).toBe('Ann "Annie" Lee');
});

it("an account without a name enrolls as before", async () => {
  expect(await enroll()).toBe("https://site.example/p/course/thanks?status=enrolled");
  expect(state.written[0]).not.toHaveProperty("name");
});
