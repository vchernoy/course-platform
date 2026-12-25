/**
 * The hourly limit on discount codes that don't work (lib/code-throttle.ts) applies on the sales page
 * to everyone signed in, an owner or editor with the "view as visitor" cookie included. The real page
 * function and the real throttle run here; Clerk, cookies, Redis and the discount rules are fakes.
 */
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const GOOD_CODE = "ZQ7K";
const SLUG = "investing-basics-2026-05";
const state = vi.hoisted(() => ({
  email: "",
  userId: "",
  viewAs: undefined as string | undefined,
  editors: new Set<string>(),
  tries: new Map<string, Set<string>>(),
  redisCalls: 0,
  checked: [] as string[][],
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: state.userId || null }),
  currentUser: async () => (state.email ? { id: state.userId, createdAt: 0, primaryEmailAddress: { emailAddress: state.email, verification: { status: "verified" } }, emailAddresses: [] } : null),
  clerkClient: async () => ({ users: { getUser: async () => null } }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "cp_view_as" && state.viewAs ? { value: state.viewAs } : undefined) }),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/admin-auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/admin-auth")>()),
  canAdminMutateOffering: (email: string | undefined) => Boolean(email && state.editors.has(email)),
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
vi.mock("@/lib/referral-visit", () => ({ trackReferralVisit: async () => undefined }));
vi.mock("@/lib/code-link-visit", () => ({ trackCodeLinkVisit: async () => undefined }));
vi.mock("@/lib/referral-profile", () => ({
  loadReferralSettings: () => ({}),
  referralDiscountRule: () => null,
  referralsWithCookie: async () => ({}),
  referrerForPurchase: async () => null,
}));
vi.mock("@/lib/credit-reserve", () => ({
  creditPeek: () => null,
  quoteWithFreeCredit: async (quoteFor: (excluded: ReadonlySet<string>) => unknown) => ({ quote: quoteFor(new Set()), heldElsewhere: false }),
}));
// The customer's private discount rules: one short code, 100% off.
vi.mock("@/lib/discount-live-uses", () => ({ liveUses: async () => undefined }));
vi.mock("@/lib/discounts-load", () => ({
  NO_LIVE_USES: undefined,
  quoteForBuyer: (_slug: string, _offering: unknown, _email: string | null, codes: readonly string[]) => {
    state.checked.push([...codes]);
    const hit = codes.includes(GOOD_CODE);
    return {
      listMinor: 30000,
      totalMinor: hit ? 0 : 30000,
      discountMinor: hit ? 30000 : 0,
      applied: hit ? [{ id: "promo", label: "Promo", code: GOOD_CODE, percent: 100, savedMinor: 30000 }] : [],
      invalidCodes: codes.filter((c) => c !== GOOD_CODE),
    };
  },
}));
// A working Redis for the REAL lib/code-throttle.ts (its ADD script: SADD, then SCARD).
vi.mock("@/lib/redis-env", () => ({
  redisFromEnv: () => ({
    eval: async (_script: string, keys: string[], args: string[]) => {
      state.redisCalls++;
      const set = state.tries.get(keys[0]!) ?? new Set<string>();
      for (const c of args.slice(1)) set.add(c);
      state.tries.set(keys[0]!, set);
      return set.size;
    },
    srem: async (key: string, ...members: string[]) => {
      state.redisCalls++;
      for (const m of members) state.tries.get(key)?.delete(m);
      return members.length;
    },
  }),
}));

import Page from "@/app/p/[offeringSlug]/page";
import { DISTINCT_CODES_PER_HOUR } from "@/lib/code-throttle";

type Price = { total: string; codes: string[]; invalidCodes: string[]; codeLimit?: boolean; free?: boolean };

function findViewer(node: unknown): { price?: Price } | undefined {
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = findViewer(n);
      if (hit) return hit;
    }
    return undefined;
  }
  const props = (node as ReactElement<Record<string, unknown>>).props;
  if (!props) return undefined;
  if ("viewer" in props && "enrollment" in props) return props.viewer as { price?: Price };
  return findViewer(props.children);
}

/** One page view of /p/<slug>?code=<codes>, as this visitor. */
async function view(codes: string[]): Promise<Price | undefined> {
  const el = await Page({ params: Promise.resolve({ offeringSlug: SLUG }), searchParams: Promise.resolve({ code: codes.join(",") }) });
  return findViewer(el)?.price;
}

/** Wrong 4-character codes, all different. */
const wrong = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `W${String(from + i).padStart(3, "0")}`);

beforeEach(() => {
  state.email = "";
  state.userId = "";
  state.viewAs = undefined;
  state.editors = new Set(["editor@x.test"]);
  state.tries = new Map();
  state.redisCalls = 0;
  state.checked = [];
});

describe("discount codes on /p/<slug>", () => {
  it("a signed-in visitor is cut off after the hourly number of wrong codes, and then no code is checked", async () => {
    state.email = "visitor@x.test";
    state.userId = "user_visitor0001";
    for (const c of wrong(DISTINCT_CODES_PER_HOUR)) expect((await view([c]))?.codeLimit).toBeUndefined();
    expect((await view(["W999"]))?.codeLimit).toBe(true);
    const right = await view([GOOD_CODE]);
    expect(right?.codeLimit).toBe(true);
    expect(right?.codes).toEqual([]);
    expect(state.checked.at(-1)).toEqual([]);
  });

  it("an editor with the view-as cookie is limited the same way", async () => {
    state.email = "editor@x.test";
    state.userId = "user_editor00001";
    state.viewAs = "visitor";
    for (const c of wrong(DISTINCT_CODES_PER_HOUR)) expect((await view([c]))?.codeLimit).toBeUndefined();
    expect(state.redisCalls).toBeGreaterThan(0);
    const over = await view(["W999"]);
    expect(over?.codeLimit).toBe(true);
    const right = await view(["W001", GOOD_CODE]);
    expect(right?.codeLimit).toBe(true);
    expect(right?.codes).toEqual([]);
    expect(right?.free).not.toBe(true);
  });

  it("a code that works doesn't use the allowance, with or without the view-as cookie", async () => {
    state.email = "editor@x.test";
    state.userId = "user_editor00001";
    state.viewAs = "visitor";
    for (let i = 0; i < DISTINCT_CODES_PER_HOUR * 2; i++) expect((await view([GOOD_CODE]))?.codeLimit).toBeUndefined();
  });
});
