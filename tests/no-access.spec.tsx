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
vi.mock("@/lib/content-roots", () => ({ customerOfOffering: () => state.customer }));
vi.mock("@/lib/question-email", () => ({ fallbackRecipient: () => state.replyTo }));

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
  };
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
  const listedSite: ListedSite = { slug: "site", title: "Site", unlisted: false };
  const privateSite: ListedSite = { slug: "ps", title: "Private", unlisted: false, label: "Private" };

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
