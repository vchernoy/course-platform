import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OfferingMeta } from "@/lib/offerings";

const state = vi.hoisted(() => ({
  userId: "user_1" as string | null,
  offerings: {} as Record<string, unknown>,
  paymentsReady: true,
  customer: "acme" as string | null,
  replyTo: "help@example.com",
  canView: false,
  sites: {} as Record<string, unknown>,
  siteCustomer: "acme" as string | null,
  siteTeam: false,
  memberOf: new Set<string>(),
  missingPages: [] as string[],
  paused: false,
}));

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/offerings", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/offerings")>();
  return {
    ...real,
    loadOffering: (slug: string) => {
      if (!(slug in state.offerings)) throw new Error("Offering not found");
      return state.offerings[slug];
    },
  };
});
vi.mock("@/lib/authz", () => ({
  getCurrentUserEmail: async () => (state.userId ? "student@example.com" : undefined),
  canViewOffering: async () => state.canView,
}));
vi.mock("@/lib/payments-ready", () => ({ platformPaymentsReady: () => state.paymentsReady }));
vi.mock("@/lib/content-roots", () => ({ customerOfOffering: () => state.customer, customerOfSite: () => state.siteCustomer }));
// The site page route's real check (lib/site-page-load.ts, lib/site-access.ts) runs on these sites.
vi.mock("@/lib/sites", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sites")>();
  return {
    ...real,
    loadSite: (slug: string) => {
      if (!(slug in state.sites)) throw new Error("Site not found");
      return real.validateSiteContent(state.sites[slug]);
    },
    loadSitePageSource: (site: string, page: string) => {
      if (state.missingPages.includes(`${site}/${page}`)) throw new Error("Site page missing");
      return "# Sales page\n";
    },
  };
});
vi.mock("@/lib/site-viewer", () => ({
  currentSiteViewer: async () => (state.userId ? { email: "student@example.com", isTeam: state.siteTeam } : { isTeam: false }),
}));
vi.mock("@/lib/user-groups", () => ({
  loadGroupsForCustomer: () => ({ alumni: { id: "alumni", title: "Alumni", paidFor: [], emails: [] } }),
  emailGroups: () => state.memberOf,
}));
vi.mock("@/lib/question-email", () => ({ fallbackRecipient: () => state.replyTo }));

vi.mock("@/lib/paused-access", async (orig) => ({ ...(await orig<typeof import("@/lib/paused-access")>()), accessPausedByDispute: () => state.paused }));

import { offeringNoAccessHelp } from "@/lib/no-access-actions";
import { offeringNextStep, purchaseOpenNow } from "@/lib/no-access";
import { offeringSlugFromPath } from "@/lib/no-access-path";
import { NoAccessNextSteps } from "@/components/NoAccessNextSteps";
import { EmptyDashboard, publiclyListedCount } from "@/components/dashboard/EmptyDashboard";
import type { ListedOffering, ListedSite } from "@/lib/listings";

const modules = [{ slug: "m1", title: "M1", lessons: [{ slug: "l1", title: "L1" }] }];
const course = (extra: Partial<OfferingMeta>): OfferingMeta => ({ title: "Course", format: "course", modules, ...extra });
const PAID = { status: "open", amount: 480, price: "$480" } as const;

beforeEach(() => {
  state.userId = "user_1";
  state.paymentsReady = true;
  state.customer = "acme";
  state.canView = false;
  state.siteCustomer = "acme";
  state.siteTeam = false;
  state.memberOf = new Set();
  state.missingPages = [];
  state.paused = false;
  const nav = [{ title: "Home", page: "index" }];
  state.sites = {
    shop: { title: "Shop", visibility: "unlisted", navigation: nav, pages: { buy: { visibility: "unlisted" } } },
    pubsite: { title: "Pub", visibility: "public", navigation: nav },
    draftsite: { title: "Draft", visibility: "public", draft: true, navigation: nav },
    privsite: { title: "Private", visibility: "private", sharedWith: ["someone@example.com"], navigation: nav },
    groupsite: { title: "Group", visibility: "public", access: "group:alumni", navigation: nav },
    draftpage: { title: "DP", visibility: "public", navigation: nav, pages: { buy: { draft: true } } },
    soonsite: { title: "Soon", visibility: "public", opensAt: "2999-01-01", navigation: nav },
  };
  state.offerings = {
    open: course({ visibility: "public", enrollment: PAID }),
    unlisted: course({ visibility: "unlisted", enrollment: PAID }),
    priv: course({ visibility: "private", enrollment: PAID }),
    nolanding: course({ enrollment: PAID }),
    draft: course({ visibility: "public", draft: true, enrollment: PAID }),
    soon: course({ visibility: "public", opensAt: "2999-01-01", enrollment: PAID }),
    closed: course({ visibility: "public", enrollment: { status: "closed", price: "$480" } }),
    waitlist: course({ visibility: "public", enrollment: { status: "waitlist" } }),
    link: course({ visibility: "public", enrollment: { status: "open", paymentUrl: "https://pay.example.com/x" } }),
    noenroll: course({ visibility: "public" }),
    // The real case: an unlisted course on a waitlist, sold through an unlisted site's home page.
    "via-site": course({ visibility: "unlisted", enrollment: { status: "waitlist" }, salesPage: { site: "shop", page: "index" } }),
    "via-site-open": course({ visibility: "unlisted", enrollment: PAID, salesPage: { site: "shop", page: "buy" } }),
    "via-site-private": course({ visibility: "private", enrollment: PAID, salesPage: { site: "pubsite", page: "index" } }),
  };
  const sold = (site: string, page = "index", extra: Partial<OfferingMeta> = {}) =>
    course({ visibility: "private", enrollment: PAID, salesPage: { site, page }, ...extra });
  state.offerings["via-draft-site"] = sold("draftsite");
  state.offerings["via-priv-site"] = sold("privsite");
  state.offerings["via-group-site"] = sold("groupsite");
  state.offerings["via-draft-page"] = sold("draftpage", "buy");
  state.offerings["via-soon-site"] = sold("soonsite");
  state.offerings["via-missing-site"] = sold("nosuchsite");
  state.offerings["via-draft-page-with-landing"] = sold("draftpage", "buy", { visibility: "public" });
  state.offerings["draft-via-site"] = sold("pubsite", "index", { draft: true });
});

describe("no-access page: next step for a course", () => {
  it("a visible public sales page with checkout open: link, open for enrollment, the course's contact", async () => {
    expect(await offeringNoAccessHelp("open")).toEqual({
      nextStep: { href: "/p/open", enrollmentOpen: true },
      contact: "help@example.com",
    });
  });

  it("an unlisted sales page opens for anyone with the link, so it is offered too", async () => {
    expect((await offeringNoAccessHelp("unlisted")).nextStep).toEqual({ href: "/p/unlisted", enrollmentOpen: true });
  });

  it("private, no landing, draft or not-yet-open: no link and only the platform contact", async () => {
    for (const slug of ["priv", "nolanding", "draft", "soon", "missing"]) {
      expect(await offeringNoAccessHelp(slug), slug).toEqual({ nextStep: null, contact: "support@activepress.app" });
    }
  });

  it("purchase closed, waitlist, no enrollment or payments not set up: the page, but not 'open for enrollment'", async () => {
    for (const slug of ["closed", "waitlist", "noenroll"]) {
      expect((await offeringNoAccessHelp(slug)).nextStep, slug).toEqual({ href: `/p/${slug}`, enrollmentOpen: false });
    }
    state.paymentsReady = false;
    expect((await offeringNoAccessHelp("open")).nextStep).toEqual({ href: "/p/open", enrollmentOpen: false });
  });

  it("a payment link counts as open (the sales page shows its button)", async () => {
    state.paymentsReady = false;
    expect((await offeringNoAccessHelp("link")).nextStep?.enrollmentOpen).toBe(true);
  });

  it("signed out or a bad slug: nothing", async () => {
    expect((await offeringNoAccessHelp("../x")).nextStep).toBeNull();
    expect((await offeringNoAccessHelp(42)).nextStep).toBeNull();
    state.userId = null;
    expect((await offeringNoAccessHelp("open")).nextStep).toBeNull();
  });

  it("someone who can open the course (enrolled, editor) gets nothing from it", async () => {
    state.canView = true;
    expect((await offeringNoAccessHelp("open")).nextStep).toBeNull();
  });

  it("someone whose payment is disputed reads that access is paused and who to write to, with nothing to buy, for a private course too", async () => {
    state.paused = true;
    for (const slug of ["open", "priv"]) {
      const help = await offeringNoAccessHelp(slug);
      expect(help).toEqual({ nextStep: null, contact: "help@example.com", paused: true });
      const html = renderToStaticMarkup(<NoAccessNextSteps help={help} />);
      expect(html).toContain("Access to this course is paused");
      expect(html).toContain("help@example.com");
      expect(html).not.toMatch(/enrollment|\/p\//);
    }
    state.canView = true;
    expect((await offeringNoAccessHelp("open")).paused).toBeUndefined();
  });

  it("the rule matches the sales page's button", () => {
    expect(purchaseOpenNow(undefined, true)).toBe(false);
    expect(purchaseOpenNow({ status: "open", amount: 10 }, false)).toBe(false);
    expect(purchaseOpenNow({ status: "open", amount: 10 }, true)).toBe(true);
    expect(purchaseOpenNow({ status: "waitlist", waitlistUrl: "https://example.com/w" }, true)).toBe(false);
    expect(offeringNextStep("x", course({ visibility: "public", opensAt: "2027-01-01" }), true, Date.parse("2026-12-31T00:00:00Z"))).toBeNull();
    expect(offeringNextStep("x", course({ visibility: "public", opensAt: "2027-01-01" }), true, Date.parse("2027-01-02T00:00:00Z"))).not.toBeNull();
  });

  it("finds the course only on course pages", () => {
    expect(offeringSlugFromPath("/offerings/spring-2027")).toBe("spring-2027");
    expect(offeringSlugFromPath("/offerings/spring-2027/lesson-1")).toBe("spring-2027");
    expect(offeringSlugFromPath("/admin/offerings/spring-2027")).toBeNull();
    expect(offeringSlugFromPath("/offerings/%E0%A4%A")).toBeNull();
    expect(offeringSlugFromPath(null)).toBeNull();
  });
});

describe("no-access page: salesPage on a site", () => {
  it("a site page this viewer may read is linked instead of /p", async () => {
    expect(await offeringNoAccessHelp("via-site")).toEqual({ nextStep: { href: "/s/shop", enrollmentOpen: false }, contact: "help@example.com" });
    expect((await offeringNoAccessHelp("via-site-open")).nextStep).toEqual({ href: "/s/shop/buy", enrollmentOpen: true });
  });

  it("a private course sold through a public site: linked, but checkout is off, so not 'open for enrollment'", async () => {
    expect((await offeringNoAccessHelp("via-site-private")).nextStep).toEqual({ href: "/s/pubsite", enrollmentOpen: false });
  });

  it("a draft, scheduled, private or group-only sales page, or a missing site: no link", async () => {
    for (const slug of ["via-draft-site", "via-priv-site", "via-group-site", "via-draft-page", "via-soon-site", "via-missing-site"]) {
      expect(await offeringNoAccessHelp(slug), slug).toEqual({ nextStep: null, contact: "support@activepress.app" });
    }
  });

  it("a hidden sales page falls back to the /p rule", async () => {
    expect((await offeringNoAccessHelp("via-draft-page-with-landing")).nextStep).toEqual({ href: "/p/via-draft-page-with-landing", enrollmentOpen: true });
  });

  it("a sales page that is gone or broken (#353): the course's own page if everyone may open it, else no link", async () => {
    const own = { href: "/p/via-site-open", enrollmentOpen: true };
    const gone = async () => {
      expect((await offeringNoAccessHelp("via-site-open")).nextStep).toEqual(own);
      state.offerings["via-site-open"] = { ...(state.offerings["via-site-open"] as OfferingMeta), visibility: "private" };
      expect(await offeringNoAccessHelp("via-site-open")).toEqual({ nextStep: null, contact: "support@activepress.app" });
      state.offerings["via-site-open"] = { ...(state.offerings["via-site-open"] as OfferingMeta), visibility: "unlisted" };
    };
    state.missingPages = ["shop/buy"];
    await gone();
    state.missingPages = [];
    state.sites.shop = { title: 7 };
    await gone();
    delete state.sites.shop;
    state.siteCustomer = null;
    await gone();
  });

  it("the viewer's own rights decide: a group member, or the site's team, may read it", async () => {
    state.memberOf = new Set(["alumni"]);
    expect((await offeringNoAccessHelp("via-group-site")).nextStep?.href).toBe("/s/groupsite");
    state.memberOf = new Set();
    state.siteTeam = true;
    expect((await offeringNoAccessHelp("via-draft-site")).nextStep?.href).toBe("/s/draftsite");
  });

  it("another customer's site, or a draft course, is never linked", async () => {
    state.siteCustomer = "other";
    expect((await offeringNoAccessHelp("via-site-private")).nextStep).toBeNull();
    // An unlisted course still has its own /p page to fall back to.
    expect((await offeringNoAccessHelp("via-site")).nextStep?.href).toBe("/p/via-site");
    state.siteCustomer = "acme";
    expect((await offeringNoAccessHelp("draft-via-site")).nextStep).toBeNull();
  });
});

describe("no-access page: what it shows", () => {
  it("open for enrollment", () => {
    const html = renderToStaticMarkup(<NoAccessNextSteps help={{ nextStep: { href: "/p/open", enrollmentOpen: true }, contact: "help@example.com" }} />);
    expect(html).toContain("This course is open for enrollment");
    expect(html).toContain('href="/p/open"');
    expect(html).toContain("Go to the course page");
    expect(html).toContain("mailto:help@example.com");
  });

  it("enrollment not open: just the course page", () => {
    const html = renderToStaticMarkup(<NoAccessNextSteps help={{ nextStep: { href: "/p/closed", enrollmentOpen: false }, contact: "help@example.com" }} />);
    expect(html).not.toContain("open for enrollment");
    expect(html).toContain("See the course page");
  });

  it("no page: no link, only the contact", () => {
    const html = renderToStaticMarkup(<NoAccessNextSteps help={{ nextStep: null, contact: "support@activepress.app" }} />);
    expect(html).not.toContain("/p/");
    expect(html).not.toContain("course page");
    expect(html).toContain("support@activepress.app");
  });
});

describe("empty dashboard", () => {
  const offering = course({ visibility: "public" });
  const listedOffering: ListedOffering = { slug: "pub", offering, unlisted: false };
  const unlistedOffering: ListedOffering = { slug: "unl", offering, unlisted: true };
  const draftOffering: ListedOffering = { slug: "drf", offering, unlisted: true, label: "Draft" };
  const listedSite: ListedSite = { slug: "site", title: "Site", href: "/s/site", unlisted: false };
  const privateSite: ListedSite = { slug: "ps", title: "Private", href: "/s/ps", unlisted: false, label: "Private" };

  it("counts only what everyone sees listed", () => {
    expect(publiclyListedCount([listedOffering, unlistedOffering], [])).toBe(1);
    expect(publiclyListedCount([unlistedOffering, draftOffering], [privateSite])).toBe(0);
    expect(publiclyListedCount([], [listedSite])).toBe(1);
  });

  it("listed courses: the hint and Browse courses", () => {
    const html = renderToStaticMarkup(<EmptyDashboard email="student@example.com" hasAvailable browse={publiclyListedCount([listedOffering], []) > 0} />);
    expect(html).toContain("student@example.com");
    expect(html).toContain("Bought a course with a different email? Sign out and sign in with that email.");
    expect(html).toContain("Browse courses");
    expect(html).toContain('href="#group-available"');
  });

  it("unlisted-only: the hint, nothing else", () => {
    const html = renderToStaticMarkup(<EmptyDashboard email="student@example.com" hasAvailable={false} browse={publiclyListedCount([unlistedOffering], [privateSite]) > 0} />);
    expect(html).toContain("Bought a course with a different email?");
    expect(html).not.toContain("Browse courses");
  });
});
