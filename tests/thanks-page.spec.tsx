/** The page after checkout, /p/<slug>/thanks: who sees it, also while the course's file has a mistake (#493). */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ course: "public" as "public" | "private" | "broken", access: false }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("404");
  },
}));
vi.mock("@/lib/authz", () => ({ canAccessOfferingNow: async () => state.access, getCurrentUserEmail: async () => "buyer@example.com" }));
vi.mock("@/lib/offerings", () => ({
  isPublicOfferingLanding: (o: { visibility: string }) => o.visibility === "public",
  loadOffering: () => {
    if (state.course === "broken") throw new Error('offering.yaml: unknown key "acess"');
    return { title: "Course A", visibility: state.course };
  },
}));

import Page from "@/app/p/[offeringSlug]/thanks/page";

const page = async (status?: string) =>
  renderToStaticMarkup(await Page({ params: Promise.resolve({ offeringSlug: "course-a" }), searchParams: Promise.resolve(status ? { status } : {}) }));
beforeEach(() => void Object.assign(state, { course: "public", access: false }));

describe("the page after checkout", () => {
  it("names the class to a buyer who has access, and says what is known to the others", async () => {
    expect(await page("unknown")).toContain("We could not confirm your payment");
    expect(await page("enrolled")).toContain("We could not confirm your payment");
    expect(await page("processing")).toContain("still being processed");
    expect(await page()).toContain("We add your email to the class");
    state.access = true;
    const enrolled = await page("enrolled");
    expect(enrolled).toContain("Course A");
    expect(enrolled).toContain("Open the class");
  });

  it("is not there for a course without a public page", async () => {
    Object.assign(state, { course: "private", access: true });
    await expect(page("enrolled")).rejects.toThrow("404");
  });

  it("while the course's file has a mistake, it thanks the buyer without a link to the class, and isn't there for anyone else", async () => {
    Object.assign(state, { course: "broken", access: true });
    const thanks = await page("enrolled");
    expect(thanks).toContain("Your payment was received");
    expect(thanks).toContain("a mistake on our side");
    expect(thanks).not.toMatch(/acess|offering\.yaml|\/offerings\/|\/p\//);
    for (const status of [undefined, "processing", "unknown"]) await expect(page(status)).rejects.toThrow("404");
    state.access = false;
    await expect(page("enrolled")).rejects.toThrow("404");
  });
});
