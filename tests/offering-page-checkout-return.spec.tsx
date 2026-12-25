/**
 * /p/<slug> after checkout sent the buyer back because the price changed: it shows the price checkout
 * has, also when their referral click couldn't be saved, and keeps the news box they ticked. The real
 * page function runs here; Clerk, cookies, the referral profile and the discount rules are fakes.
 */
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnrollmentViewer } from "@/components/offering/EnrollmentSection";

const SLUG = "investing-basics-2026-05";
const state = vi.hoisted(() => ({ cookies: {} as Record<string, string>, savedClick: false, newsletter: true }));

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: "user_a" }),
  currentUser: async () => ({ id: "user_a", createdAt: 0, primaryEmailAddress: { emailAddress: "pat@example.com", verification: { status: "verified" } }, emailAddresses: [] }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (state.cookies[name] ? { value: state.cookies[name] } : undefined) }),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/offerings", async (orig) => {
  const real = await orig<typeof import("@/lib/offerings")>();
  return {
    ...real,
    loadOffering: (slug: string) => ({ ...real.loadOffering(slug), visibility: "public", enrollment: { status: "open", amount: 300, currency: "usd" } }),
    isPublicOfferingLanding: () => true,
  };
});
vi.mock("@/lib/students", async (orig) => ({ ...(await orig<typeof import("@/lib/students")>()), emailHasOfferingAccess: () => false }));
vi.mock("@/lib/payments-ready", () => ({ platformPaymentsReady: () => true }));
vi.mock("@/lib/kit", async (orig) => ({ ...(await orig<typeof import("@/lib/kit")>()), kitApiKey: () => (state.newsletter ? "key" : null) }));
vi.mock("@/lib/referral-visit", () => ({ trackReferralVisit: async () => undefined }));
vi.mock("@/lib/code-link-visit", () => ({ trackCodeLinkVisit: async () => undefined }));
vi.mock("@/lib/referral-profile", () => ({
  loadReferralSettings: () => ({}),
  referralDiscountRule: () => ({ id: "referral" }),
  referralsWithCookie: async (_user: unknown, cookie: string | undefined) => (cookie || state.savedClick ? { [SLUG]: {} } : {}),
  referrerForPurchase: async () => "user_b",
}));
vi.mock("@/lib/credit-reserve", () => ({
  creditPeek: () => null,
  quoteWithFreeCredit: async (quoteFor: (excluded: ReadonlySet<string>) => unknown) => ({ quote: quoteFor(new Set()), heldElsewhere: false }),
}));
vi.mock("@/lib/discount-live-uses", () => ({ liveUses: async () => undefined }));
vi.mock("@/lib/code-throttle", () => ({ mayTryCodes: async () => true, codesWorked: async () => undefined, noteWrongCodes: async () => undefined }));
vi.mock("@/lib/discounts-load", () => ({
  NO_LIVE_USES: undefined,
  quoteForBuyer: (_s: string, _o: unknown, _e: unknown, _c: unknown, _n: number, extra: unknown[]) => ({ listMinor: 30000, totalMinor: extra.length ? 28000 : 30000, applied: [], invalidCodes: [] }),
}));

import Page from "@/app/p/[offeringSlug]/page";
import { NEWS_COOKIE } from "@/lib/checkout-return";
import { REF_COOKIE } from "@/lib/referral-attribution";

function findViewer(node: unknown): EnrollmentViewer | undefined {
  if (Array.isArray(node)) return node.map(findViewer).find(Boolean);
  const props = (node as ReactElement<Record<string, unknown>> | null)?.props;
  if (!props) return undefined;
  return "viewer" in props ? (props.viewer as EnrollmentViewer) : findViewer(props.children);
}

const view = async (query: Record<string, string> = {}) => findViewer(await Page({ params: Promise.resolve({ offeringSlug: SLUG }), searchParams: Promise.resolve(query) }))!;

beforeEach(() => {
  Object.assign(state, { cookies: {}, savedClick: false, newsletter: true });
});

describe("the page after checkout sent the buyer back", () => {
  it("a referral click that couldn't be saved no longer lowers the price, so the next try goes through", async () => {
    state.cookies[REF_COOKIE] = "click";
    expect((await view()).price?.totalMinor).toBe(28000);
    for (const checkout of ["price-changed", "code-ended"]) expect((await view({ checkout })).price?.totalMinor).toBe(30000);
    state.savedClick = true;
    expect((await view({ checkout: "price-changed" })).price?.totalMinor).toBe(28000);
  });

  it("the news box is ticked only on such a return, by this buyer's own cookie", async () => {
    expect((await view({ checkout: "price-changed", news: "1" })).newsTicked).toBeUndefined();
    state.cookies[NEWS_COOKIE] = "user_b"; // someone else on this browser
    expect((await view({ checkout: "price-changed" })).newsTicked).toBeUndefined();
    state.cookies[NEWS_COOKIE] = "user_a";
    for (const checkout of ["price-changed", "code-ended"]) expect((await view({ checkout })).newsTicked).toBe(true);
    expect((await view()).newsTicked).toBeUndefined();
    expect((await view({ checkout: "rate-limit" })).newsTicked).toBeUndefined();
    state.newsletter = false;
    expect((await view({ checkout: "price-changed" })).newsTicked).toBeUndefined();
  });
});
