import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OfferingMeta } from "@/lib/offerings";

/** Referral links to a course's sales page on a site (`salesPage` in offering.yaml). */
const state = vi.hoisted(() => ({
  offerings: {} as Record<string, unknown>,
  offeringCustomer: {} as Record<string, string>,
  sites: {} as Record<string, unknown>,
  siteCustomer: {} as Record<string, string>,
  cookie: undefined as string | undefined,
  headers: {} as Record<string, string>,
  user: null as null | { id: string; createdAt: number; privateMetadata: Record<string, unknown> },
  clicks: [] as { offering: string; referrer: string; visitor: string | null; source: string }[],
  metadataWrites: [] as { userId: string; meta: Record<string, unknown> }[],
  pending: [] as Promise<unknown>[],
}));

vi.mock("@/lib/offerings", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/offerings")>();
  return {
    ...real,
    listOfferingSlugs: () => Object.keys(state.offerings),
    loadOffering: (slug: string) => {
      if (!(slug in state.offerings)) throw new Error("Offering not found");
      return state.offerings[slug];
    },
  };
});
vi.mock("@/lib/content-roots", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/content-roots")>();
  return {
    ...real,
    customerOfOffering: (slug: string) => state.offeringCustomer[slug] ?? null,
    customerOfSite: (slug: string) => state.siteCustomer[slug] ?? null,
  };
});
vi.mock("@/lib/sites", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sites")>();
  return {
    ...real,
    loadSite: (slug: string) => {
      if (!(slug in state.sites)) throw new Error("Site not found");
      return real.validateSiteContent(state.sites[slug]);
    },
    loadSitePageSource: () => "# Sales page\n",
  };
});
vi.mock("next/headers", () => ({
  headers: async () => new Headers(state.headers),
  cookies: async () => ({ get: (name: string) => (name === "cp_ref" && state.cookie ? { name, value: state.cookie } : undefined) }),
}));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void state.pending.push(Promise.resolve().then(fn)) }));
vi.mock("@clerk/nextjs/server", () => {
  const users = {
    getUser: async (id: string) => ({ id, privateMetadata: state.user?.id === id ? state.user.privateMetadata : {} }),
    updateUserMetadata: async (userId: string, { privateMetadata }: { privateMetadata: Record<string, unknown> }) => {
      state.metadataWrites.push({ userId, meta: privateMetadata });
      if (state.user?.id === userId) {
        const prev = (state.user.privateMetadata.referrals ?? {}) as Record<string, unknown>;
        state.user.privateMetadata = { ...state.user.privateMetadata, referrals: { ...prev, ...(privateMetadata.referrals as object) } };
      }
    },
  };
  return { currentUser: async () => state.user, clerkClient: async () => ({ users }) };
});
vi.mock("@/lib/referral-stats", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/referral-stats")>();
  return {
    ...real,
    statsStore: () => ({}) as never,
    recordClick: async (_store: unknown, offering: string, referrer: string, visitor: string | null, source: string) => {
      state.clicks.push({ offering, referrer, visitor, source });
    },
    recordSignup: async () => true,
  };
});

import { offeringForSalesPage, referralLinkHref } from "@/lib/referral-sales-page";
import { trackReferralVisit, trackSalesPageReferralVisit } from "@/lib/referral-visit";
import { referralsWithCookie } from "@/lib/referral-profile";
import { referralCode, referralSecret } from "@/lib/referrals";
import { parseRefCookie, salesPageKey, serializeRefCookie, signedTouch, withClick } from "@/lib/referral-attribution";

const REFERRER = "user_REFERRER0001";
const VISITOR = "user_VISITOR00001";
const modules = [{ slug: "m1", title: "M1", lessons: [{ slug: "l1", title: "L1" }] }];
const PAID = { status: "open", amount: 480, price: "$480" } as const;
const course = (extra: Partial<OfferingMeta>): OfferingMeta => ({ title: "Course", format: "course", modules, visibility: "public", enrollment: PAID, ...extra });
const nav = [{ title: "Home", page: "index" }, { title: "Buy", page: "buy" }];
const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15";

process.env.REFERRAL_SECRET = "test-secret";
const secret = referralSecret()!;
const code = referralCode(secret, REFERRER)!;

/** The cookie the middleware writes for a click on this key (course slug or sales page key). */
async function clickCookie(key: string, at: number, prev?: string): Promise<string> {
  return serializeRefCookie(withClick(parseRefCookie(prev), key, await signedTouch(secret, key, code, at)));
}

async function settle() {
  while (state.pending.length) await state.pending.shift();
}

beforeEach(() => {
  state.offerings = {
    spring: course({ salesPage: { site: "shop", page: "buy" } }),
    plain: course({}),
    homepage: course({ salesPage: { site: "home", page: "index" } }),
    // Two courses share one page: a link there couldn't say which.
    twin1: course({ salesPage: { site: "shared", page: "index" } }),
    twin2: course({ salesPage: { site: "shared", page: "index" } }),
    privpage: course({ salesPage: { site: "privsite", page: "index" } }),
    other: course({ salesPage: { site: "theirs", page: "index" } }),
  };
  state.offeringCustomer = { spring: "acme", plain: "acme", homepage: "acme", twin1: "acme", twin2: "acme", privpage: "acme", other: "acme" };
  state.sites = {
    shop: { title: "Shop", visibility: "public", navigation: nav },
    home: { title: "Home", visibility: "unlisted", navigation: nav },
    shared: { title: "Shared", visibility: "public", navigation: nav },
    privsite: { title: "Private", visibility: "private", sharedWith: ["someone@example.com"], navigation: nav },
    theirs: { title: "Theirs", visibility: "public", navigation: nav },
    blog: { title: "Blog", visibility: "public", navigation: nav },
  };
  state.siteCustomer = { shop: "acme", home: "acme", shared: "acme", privsite: "acme", theirs: "other-customer", blog: "acme" };
  state.cookie = undefined;
  state.headers = { "user-agent": BROWSER, host: "activepress.app", referer: "https://t.example.com/post", "x-cp-visitor": "11111111-2222-3333-4444-555555555555" };
  state.user = null;
  state.clicks = [];
  state.metadataWrites = [];
  state.pending = [];
});

const SHOP = salesPageKey("shop", "buy", "spring");

describe("Share page link", () => {
  const href = (slug: string) => referralLinkHref(slug, state.offerings[slug] as OfferingMeta, code);
  it("points at the course's sales page, naming the course, when anyone may read it; else at /p", () => {
    expect(href("spring")).toBe(`/s/shop/buy?ref=${code}&c=spring`);
    expect(href("homepage")).toBe(`/s/home?ref=${code}&c=homepage`);
    expect(href("plain")).toBe(`/p/plain?ref=${code}`);
    // A private page, a page shared by two courses, a site of another customer: /p.
    expect(href("privpage")).toBe(`/p/privpage?ref=${code}`);
    expect(href("twin1")).toBe(`/p/twin1?ref=${code}`);
    expect(href("other")).toBe(`/p/other?ref=${code}`);
    // A draft page, a page for members: /p.
    state.sites.shop = { title: "Shop", visibility: "public", navigation: nav, pages: { buy: { draft: true } } };
    expect(href("spring")).toBe(`/p/spring?ref=${code}`);
    state.sites.shop = { title: "Shop", visibility: "public", access: "members", navigation: nav };
    expect(href("spring")).toBe(`/p/spring?ref=${code}`);
  });
  it("a site page is the sales page of exactly one course of the site's customer", () => {
    expect(offeringForSalesPage("shop", "buy")).toBe("spring");
    expect(offeringForSalesPage("shop", "index")).toBeNull();
    expect(offeringForSalesPage("blog", "index")).toBeNull();
    expect(offeringForSalesPage("shared", "index")).toBeNull();
    expect(offeringForSalesPage("theirs", "index")).toBeNull();
    expect(offeringForSalesPage("nosuch", "index")).toBeNull();
  });
});

describe("a click on the sales page", () => {
  it("is counted for its course, like a click on /p", async () => {
    await trackSalesPageReferralVisit("shop", "buy", code, "spring");
    await settle();
    expect(state.clicks).toEqual([{ offering: "spring", referrer: REFERRER, visitor: "11111111-2222-3333-4444-555555555555", source: "t.example.com" }]);
    // The same visit on /p counts the same way.
    await trackReferralVisit("spring", code);
    await settle();
    expect(state.clicks[1]).toEqual(state.clicks[0]);
  });
  it("from a link preview or a bot isn't counted", async () => {
    state.headers["user-agent"] = "TelegramBot (like TwitterBot)";
    await trackSalesPageReferralVisit("shop", "buy", code, "spring");
    await settle();
    expect(state.clicks).toEqual([]);
  });
  it("without the course, for another course, on an unrelated or private page, or with a bad code, counts for nothing", async () => {
    await trackSalesPageReferralVisit("shop", "buy", code, undefined);
    await trackSalesPageReferralVisit("shop", "buy", code, ["spring"]);
    await trackSalesPageReferralVisit("shop", "buy", code, "plain");
    await trackSalesPageReferralVisit("blog", "index", code, "spring");
    await trackSalesPageReferralVisit("shop", "index", code, "spring");
    await trackSalesPageReferralVisit("shared", "index", code, "twin1");
    await trackSalesPageReferralVisit("privsite", "index", code, "privpage");
    await trackSalesPageReferralVisit("shop", "buy", "user_REFERRER0001.forgedforgedforg", "spring");
    await trackSalesPageReferralVisit("shop", "buy", ["x"], "spring");
    await settle();
    expect(state.clicks).toEqual([]);
  });
  it("moves into the signed-in visitor's profile under its course, merged with its /p clicks", async () => {
    state.user = { id: VISITOR, createdAt: 0, privateMetadata: {} };
    // The middleware already kept an earlier /p click and this page's click in the cookie.
    state.cookie = await clickCookie(SHOP, 2000, await clickCookie("spring", 1000));
    await trackSalesPageReferralVisit("shop", "buy", code, "spring");
    await settle();
    const referrals = (state.user.privateMetadata.referrals ?? {}) as Record<string, { first: { at: number }; last: { at: number; referrer: string } }>;
    expect(Object.keys(referrals)).toEqual(["spring"]);
    expect(referrals.spring!.first.at).toBe(1000);
    expect(referrals.spring!.last.referrer).toBe(REFERRER);
    expect(referrals.spring!.last.at).toBeGreaterThanOrEqual(2000);
    expect(state.clicks.map((c) => c.offering)).toEqual(["spring"]);
  });
});

describe("clicks read at checkout and on the course page", () => {
  const buyer = () => ({ id: VISITOR, createdAt: 0, privateMetadata: {} });
  it("a sales page click counts for its course", async () => {
    const got = await referralsWithCookie(buyer(), await clickCookie(SHOP, 1000));
    expect(got).toEqual({ spring: { first: { referrer: REFERRER, at: 1000 }, last: { referrer: REFERRER, at: 1000 } } });
  });
  it("a click on any other site page, or for a course that page isn't the sales page of, is ignored", async () => {
    let cookie = await clickCookie(salesPageKey("blog", "index", "spring"), 1000);
    cookie = await clickCookie(salesPageKey("shared", "index", "twin1"), 1100, cookie);
    cookie = await clickCookie(salesPageKey("theirs", "index", "other"), 1200, cookie);
    cookie = await clickCookie(salesPageKey("shop", "buy", "plain"), 1300, cookie);
    expect(await referralsWithCookie(buyer(), cookie)).toEqual({});
  });
  it("a click stays with the course it was made for: salesPage moved to another course later, it's dropped", async () => {
    const cookie = await clickCookie(SHOP, 1000);
    state.offerings.spring = course({});
    state.offerings.plain = course({ salesPage: { site: "shop", page: "buy" } });
    expect(await referralsWithCookie(buyer(), cookie)).toEqual({});
  });
  it("a sales page that is no longer open to anyone drops its clicks", async () => {
    const cookie = await clickCookie(SHOP, 1000);
    state.sites.shop = { title: "Shop", visibility: "private", sharedWith: ["someone@example.com"], navigation: nav };
    expect(await referralsWithCookie(buyer(), cookie)).toEqual({});
  });
  it("a click signed for one page or course can't be moved to another", async () => {
    for (const signedFor of [salesPageKey("blog", "index", "spring"), salesPageKey("shop", "buy", "plain"), "spring"]) {
      const touch = await signedTouch(secret, signedFor, code, 1000);
      const forged = serializeRefCookie(withClick([], SHOP, touch));
      expect(await referralsWithCookie(buyer(), forged)).toEqual({});
    }
  });
  it("first and last across /p and the sales page", async () => {
    let cookie = await clickCookie(SHOP, 500);
    cookie = await clickCookie("spring", 900, cookie);
    const got = await referralsWithCookie(buyer(), cookie);
    expect(got.spring).toEqual({ first: { referrer: REFERRER, at: 500 }, last: { referrer: REFERRER, at: 900 } });
  });
});
