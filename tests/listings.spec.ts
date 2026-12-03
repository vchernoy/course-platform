import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  editorOf: new Set<string>(),
  siteEditorOf: new Set<string>(),
  previewing: false,
  offerings: {} as Record<string, { visibility?: string; title: string; draft?: boolean; opensAt?: string }>,
  sites: {} as Record<string, { visibility?: string; title: string; draft?: boolean; opensAt?: string }>,
}));

vi.mock("@/lib/authz", () => ({
  canEditOfferingNow: async (_e: string | undefined, slug: string) => !state.previewing && state.editorOf.has(slug),
  viewAsFor: async (_e: string | undefined, slug: string) => (state.previewing && state.editorOf.has(slug) ? "student" : null),
}));
vi.mock("@/lib/admin-auth", () => ({ canAdminMutateSite: (_e: string | undefined, slug: string) => state.siteEditorOf.has(slug) }));
vi.mock("@/lib/offerings", () => ({
  listOfferingSlugs: () => Object.keys(state.offerings),
  loadOffering: (slug: string) => ({ ...state.offerings[slug], format: "course" }),
  effectiveOfferingVisibility: (o: { visibility?: string }) => o.visibility ?? "private",
  hasOfferingLanding: (o: { visibility?: string }) => o.visibility === "public" || o.visibility === "unlisted",
  isPublicOfferingLanding: (o: { visibility?: string; draft?: boolean; opensAt?: string }) =>
    (o.visibility === "public" || o.visibility === "unlisted") && !o.draft && !(o.opensAt && Date.parse(o.opensAt) > Date.now()),
}));
vi.mock("@/lib/sites", () => ({
  listSiteSlugs: () => Object.keys(state.sites),
  loadSite: (slug: string) => state.sites[slug],
  effectiveSiteVisibility: (s: { visibility?: string }) => s.visibility ?? "private",
  isPublicSite: (s: { visibility?: string }) => s.visibility === "public" || s.visibility === "unlisted",
}));

import { listedOfferings, listedSites, listingVisible } from "@/lib/listings";

beforeEach(() => {
  state.editorOf = new Set(["course-unlisted"]);
  state.siteEditorOf = new Set(["site-unlisted"]);
  state.previewing = false;
  state.offerings = {
    "course-public": { visibility: "public", title: "Public" },
    "course-unlisted": { visibility: "unlisted", title: "Unlisted" },
    "course-unlisted-other": { visibility: "unlisted", title: "Someone else's" },
    "course-private": { visibility: "private", title: "Private" },
  };
  state.sites = { "site-public": { visibility: "public", title: "P" }, "site-unlisted": { visibility: "unlisted", title: "U" } };
});

describe("listings: unlisted works like a draft", () => {
  it("rule", () => {
    expect(listingVisible("public", false)).toEqual({ show: true, unlisted: false });
    expect(listingVisible("unlisted", false)).toEqual({ show: false, unlisted: true });
    expect(listingVisible("unlisted", true)).toEqual({ show: true, unlisted: true });
    expect(listingVisible("private", true).show).toBe(false);
  });

  it("students and visitors see only public items", async () => {
    state.editorOf = new Set();
    state.siteEditorOf = new Set();
    expect((await listedOfferings("s@x.com")).map((o) => o.slug)).toEqual(["course-public"]);
    expect((await listedSites("s@x.com")).map((s) => s.slug)).toEqual(["site-public"]);
  });

  it("editors also see what they edit that is unlisted, marked; never private ones or others' unlisted", async () => {
    const list = await listedOfferings("e@x.com");
    expect(list.map((o) => [o.slug, o.unlisted])).toEqual([["course-public", false], ["course-unlisted", true]]);
    expect((await listedSites("e@x.com")).map((s) => [s.slug, s.unlisted])).toEqual([["site-public", false], ["site-unlisted", true]]);
  });

  it("a draft or scheduled offering is listed only for its editors, marked (#73)", async () => {
    state.offerings["course-draft"] = { visibility: "public", title: "D", draft: true };
    state.offerings["course-soon"] = { visibility: "public", title: "S", opensAt: "2999-01-01" };
    state.editorOf = new Set(["course-draft", "course-soon"]);
    expect((await listedOfferings("e@x.com")).map((o) => [o.slug, o.label])).toEqual([["course-public", undefined], ["course-draft", "Draft"], ["course-soon", "Opens 2999-01-01"]]);
    state.editorOf = new Set();
    expect((await listedOfferings("s@x.com")).map((o) => o.slug)).toEqual(["course-public"]);
  });

  it("previewing as a student hides the unlisted ones again; enrolled courses are excluded", async () => {
    state.previewing = true;
    expect((await listedOfferings("e@x.com")).map((o) => o.slug)).toEqual(["course-public"]);
    expect((await listedSites("e@x.com")).map((s) => s.slug)).toEqual(["site-public"]);
    state.previewing = false;
    expect((await listedOfferings("e@x.com", new Set(["course-public"]))).map((o) => o.slug)).toEqual(["course-unlisted"]);
  });

  it("draft, scheduled and private sites (#73): listed only for their editors, with a label", async () => {
    state.sites = {
      "site-public": { visibility: "public", title: "P" },
      "site-draft": { visibility: "public", title: "D", draft: true },
      "site-soon": { visibility: "public", title: "S", opensAt: "2999-01-01" },
      "site-private": { visibility: "private", title: "X" },
    };
    state.siteEditorOf = new Set();
    expect((await listedSites("s@x.com")).map((s) => s.slug)).toEqual(["site-public"]);
    state.siteEditorOf = new Set(["site-draft", "site-soon", "site-private"]);
    expect((await listedSites("e@x.com")).map((s) => [s.slug, s.label ?? null])).toEqual([
      ["site-public", null],
      ["site-draft", "Draft"],
      ["site-soon", "Opens 2999-01-01"],
      ["site-private", "Private"],
    ]);
  });
});
