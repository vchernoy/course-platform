import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ email: "", cookie: undefined as string | undefined, editors: new Set<string>(), students: new Set<string>(), publicPages: new Set<string>() }));

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: state.email ? "user_1" : null }),
  currentUser: async () => (state.email ? { primaryEmailAddress: { emailAddress: state.email, verification: { status: "verified" } }, emailAddresses: [] } : null),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "cp_view_as" && state.cookie ? { value: state.cookie } : undefined) }),
}));
vi.mock("@/lib/admin-auth", () => ({ canAdminMutateOffering: (email: string | undefined) => Boolean(email && state.editors.has(email)) }));
vi.mock("@/lib/offerings", async (orig) => ({
  ...(await orig<typeof import("@/lib/offerings")>()),
  loadOffering: (slug: string) => ({ slug }),
  isPublicOfferingLanding: (o: { slug: string }) => state.publicPages.has(o.slug),
}));
vi.mock("@/lib/students", () => ({
  emailHasOfferingAccess: (email: string) => state.students.has(email),
  normalizeEmail: (e: string) => e.trim().toLowerCase(),
}));

import { canEditOfferingNow, canViewOffering, viewAsFor } from "@/lib/authz";
import { parseViewAs, viewAsReturnPath } from "@/lib/view-as";

const EDITOR = "editor@x.com";
const STUDENT = "student@x.com";
const OTHER = "other@x.com";

beforeEach(() => {
  state.cookie = undefined;
  state.editors = new Set([EDITOR]);
  state.students = new Set([STUDENT]);
  state.publicPages = new Set(["c"]);
});

describe("view as (editors only)", () => {
  it("editor view: edits and views", async () => {
    expect(await viewAsFor(EDITOR, "c")).toBe(null);
    expect(await canEditOfferingNow(EDITOR, "c")).toBe(true);
    expect(await canViewOffering(EDITOR, "c")).toBe(true);
  });

  it("as a student: keeps access, loses editing (drafts hidden)", async () => {
    state.cookie = "student";
    expect(await viewAsFor(EDITOR, "c")).toBe("student");
    expect(await canEditOfferingNow(EDITOR, "c")).toBe(false);
    expect(await canViewOffering(EDITOR, "c")).toBe(true);
  });

  it("as a visitor: no access, even if also enrolled", async () => {
    state.cookie = "visitor";
    state.students.add(EDITOR);
    expect(await canEditOfferingNow(EDITOR, "c")).toBe(false);
    expect(await canViewOffering(EDITOR, "c")).toBe(false);
  });

  it("visitor mode skips offerings without a public page (editor view there, never a dead end)", async () => {
    state.cookie = "visitor";
    expect(await viewAsFor(EDITOR, "private")).toBe(null);
    expect(await canViewOffering(EDITOR, "private")).toBe(true);
    expect(await canEditOfferingNow(EDITOR, "private")).toBe(true);
    state.cookie = "student";
    expect(await viewAsFor(EDITOR, "private")).toBe("student");
  });

  it("the cookie means nothing to non-editors: it never adds or removes rights", async () => {
    for (const cookie of ["student", "visitor", "editor", undefined]) {
      state.cookie = cookie;
      expect(await viewAsFor(STUDENT, "c")).toBe(null);
      expect(await canViewOffering(STUDENT, "c")).toBe(true);
      expect(await canEditOfferingNow(STUDENT, "c")).toBe(false);
      expect(await canViewOffering(OTHER, "c")).toBe(false);
    }
  });

  it("parses only known modes and keeps return paths on this site", () => {
    expect(parseViewAs("student")).toBe("student");
    expect(parseViewAs("admin")).toBe(null);
    expect(viewAsReturnPath("/offerings/c/l1", "c", "student")).toBe("/offerings/c/l1");
    expect(viewAsReturnPath("/offerings/c/l1", "c", "visitor")).toBe("/p/c");
    expect(viewAsReturnPath("/offerings/cx", "c", "visitor")).toBe("/offerings/cx");
    expect(viewAsReturnPath("/p/c", "c", null)).toBe("/p/c");
    expect(viewAsReturnPath("/p/c?code=WINTER10", "c", "visitor")).toBe("/p/c?code=WINTER10");
    expect(viewAsReturnPath("/offerings/c/search?q=roth", "c", "student")).toBe("/offerings/c/search?q=roth");
    expect(viewAsReturnPath("/offerings/c?x=1", "c", "visitor")).toBe("/p/c");
    for (const bad of ["https://evil.com/", "//evil.com", "/\\evil.com", "javascript:x", "", 7]) {
      expect(viewAsReturnPath(bad, "c", null)).toBe("/offerings/c");
    }
  });
});

describe("POST /api/view-as", async () => {
  const { POST } = await import("@/app/api/view-as/route");
  const { NextRequest } = await import("next/server");
  const req = (fields: Record<string, string>, origin = "https://site.test") => {
    const body = new FormData();
    for (const [k, v] of Object.entries(fields)) body.set(k, v);
    return new NextRequest("https://site.test/api/view-as", { method: "POST", body, headers: { origin } });
  };

  it("sets the mode for an editor and returns to a page on this site", async () => {
    state.email = EDITOR;
    const res = await POST(req({ offering: "c", mode: "student", return: "/offerings/c/l1" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://site.test/offerings/c/l1");
    expect(res.headers.get("set-cookie")).toMatch(/cp_view_as=student;.*HttpOnly/i);
    const off = await POST(req({ offering: "c", mode: "off", return: "//evil.com" }));
    expect(off.headers.get("location")).toBe("https://site.test/offerings/c");
    expect(off.headers.get("set-cookie")).toMatch(/cp_view_as=;/);
  });

  it("refuses non-editors, signed-out users, other sites and bad slugs", async () => {
    state.email = STUDENT;
    expect((await POST(req({ offering: "c", mode: "student" }))).status).toBe(403);
    state.email = "";
    expect((await POST(req({ offering: "c", mode: "student" }))).status).toBe(403);
    state.email = EDITOR;
    expect((await POST(req({ offering: "c", mode: "student" }, "https://evil.com"))).status).toBe(403);
    expect((await POST(req({ offering: "../x", mode: "student" }))).status).toBe(400);
    expect((await POST(new NextRequest("https://site.test/api/view-as", { method: "POST" }))).status).toBe(400);
  });
});

describe("enrollment box while previewing", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const { EnrollmentSection } = await import("@/components/offering/EnrollmentSection");
  it("disables an external payment link and says why", () => {
    const enrollment = { status: "open", paymentUrl: "https://pay.example.com/x", price: "$480" } as never;
    const live = renderToStaticMarkup(createElement(EnrollmentSection, { offeringSlug: "c", enrollment }));
    expect(live).toContain('href="https://pay.example.com/x"');
    const preview = renderToStaticMarkup(createElement(EnrollmentSection, { offeringSlug: "c", enrollment, previewing: true, checkoutProblem: "preview" }));
    expect(preview).not.toContain("pay.example.com");
    expect(preview).toContain('aria-disabled="true"');
    expect(preview).toContain("payments are turned off");
  });
});
