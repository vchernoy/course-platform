import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Whose calculator values (#334) and reading marks (#347) a page restores: the server passes a hash of the signed-in account,
// and nothing on the pages cached for every signed-out reader.
const state = vi.hoisted(() => ({ userId: "user_anna" as string | null, authCalls: 0 }));
vi.mock("@clerk/nextjs/server", async (orig) => ({
  ...(await orig<object>()),
  auth: async () => {
    state.authCalls++;
    return { userId: state.userId };
  },
}));
vi.mock("@/lib/authz", async (orig) => ({
  ...(await orig<object>()),
  // An account may have no verified address: it is still a signed-in reader.
  getCurrentUserEmail: async () => undefined,
  getCurrentPerson: async () => ({ emails: [] }),
  requireOfferingAccess: async () => {},
}));
vi.mock("@/lib/lesson-access", async (orig) => ({
  ...(await orig<object>()),
  viewerLesson: async (slug: string, lesson: string) => {
    const { findLessonMeta, loadOffering } = await import("@/lib/offerings");
    const offering = loadOffering(slug);
    return { offering, canEdit: false, lesson: findLessonMeta(offering, lesson) };
  },
  viewerLessonRecordings: async () => undefined,
}));
vi.mock("@/lib/last-page-visit", () => ({ rememberLastPage: async () => {} }));
vi.mock("@/lib/progress-store", () => ({ currentProgress: async () => ({}) }));
vi.mock("@/lib/self-test-store", () => ({ currentSelfTestResults: async () => ({}) }));
vi.mock("@/lib/self-test-actions", () => ({ saveSelfTestResultAction: async () => {} }));

import LessonPage from "../app/offerings/[offeringSlug]/[lessonSlug]/page";
import SignedOutSiteIndexPage from "../app/s-anon/[siteSlug]/page";
import { LegacyInputsProvider } from "@/components/mdx/LegacyInputsProvider";
import { ArticleNavigation } from "@/components/site/ArticleNavigation";
import { SitePageArticle } from "@/components/site/site-routes";
import { currentReaderScope, readerScope } from "@/lib/reader-scope";

/** The scopes given to the calculators and article lists (or `to`) of a rendered (not yet mounted) page. */
function scopes(node: ReactNode, to: unknown = LegacyInputsProvider): (string | undefined)[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement(child)) return [];
    const { props, type } = child as ReactElement<{ scope?: string; children?: ReactNode }>;
    return [...(type === to ? [props.scope] : []), ...scopes(props.children, to)];
  });
}

beforeEach(() => {
  state.userId = "user_anna";
  state.authCalls = 0;
});

describe("the reader's scope for saved calculator values", () => {
  it("is short, stable, different per account and doesn't contain the id", async () => {
    const anna = readerScope("user_anna");
    expect(anna).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(anna).toBe(readerScope("user_anna"));
    expect(anna).not.toBe(readerScope("user_boris"));
    expect(anna).not.toContain("anna");
    expect(await currentReaderScope()).toBe(anna);
    state.userId = null;
    expect(await currentReaderScope()).toBeUndefined();
  });

  it("reaches the calculators of a lesson", async () => {
    const lesson = () => LessonPage({ params: Promise.resolve({ offeringSlug: "investing-basics-2026-05", lessonSlug: "lesson-1" }) });
    expect(scopes(await lesson())).toEqual([readerScope("user_anna")]);
    state.userId = "user_boris";
    expect(scopes(await lesson())).toEqual([readerScope("user_boris")]);
  });

  it("reaches the calculators of a site page rendered per request, only when someone is signed in", async () => {
    const page = () => SitePageArticle({ siteSlug: "demo-site", pageSlug: "index" });
    expect(scopes(await page())).toEqual([readerScope("user_anna")]);
    state.userId = null;
    expect(scopes(await page())).toEqual([undefined]);
  });

  it("reaches an article's bookmark and reading marks the same way", async () => {
    const page = () => SitePageArticle({ siteSlug: "demo-site", pageSlug: "index" });
    expect(scopes(await page(), ArticleNavigation)).toEqual([readerScope("user_anna")]);
    state.userId = null;
    expect(scopes(await page(), ArticleNavigation)).toEqual([undefined]);
  });

  it("is absent from the cached signed-out page, which doesn't ask who is signed in", async () => {
    const article = (await SignedOutSiteIndexPage({ params: Promise.resolve({ siteSlug: "demo-site" }) })) as ReactElement<Parameters<typeof SitePageArticle>[0]>;
    expect(article.type).toBe(SitePageArticle);
    const page = await SitePageArticle(article.props);
    expect(scopes(page)).toEqual([undefined]);
    expect(scopes(page, ArticleNavigation)).toEqual([undefined]);
    expect(state.authCalls).toBe(0);
  });
});
