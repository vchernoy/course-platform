import fs from "node:fs";
import path from "node:path";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

// Site pages for signed-out readers come from the CDN (#257): proxy.ts rewrites their requests to
// app/s-anon, rendered once per `revalidate` for all of them.

const state = vi.hoisted(() => ({ authCalls: 0 }));
vi.mock("@clerk/nextjs/server", async (orig) => ({
  ...(await orig<object>()),
  auth: async () => {
    state.authCalls++;
    return { userId: "user_1" };
  },
}));
vi.mock("@/lib/authz", async (orig) => ({ ...(await orig<object>()), getCurrentUserEmail: async () => "student@example.com" }));
vi.mock("@/lib/content-roots", async (orig) => ({ ...(await orig<typeof import("@/lib/content-roots")>()), customerOfSite: () => "acme" }));
vi.mock("@/lib/enrollment-writer", () => ({ enrollmentsWritable: () => true }));
vi.mock("@/lib/contact-throttle", () => ({ throttleStore: () => ({}) }));
vi.mock("@/lib/kit", async (orig) => ({ ...(await orig<object>()), kitApiKey: () => "key" }));

import { compileSitePageMdx } from "@/lib/mdx-site-compile";
import { isSignedOutSitePath, signedOutSitePath } from "@/lib/site-cache-route";
import * as anonLayout from "../app/s-anon/[siteSlug]/layout";
import * as anonIndex from "../app/s-anon/[siteSlug]/page";
import * as anonPage from "../app/s-anon/[siteSlug]/[pageSlug]/page";

const rewrite = (url: string, method = "GET") => {
  const u = new URL(url, "https://activepress.app");
  return signedOutSitePath(method, u.pathname, u.searchParams);
};

describe("which requests get the cached copy", () => {
  it("site pages and home pages, with or without tracking parameters", () => {
    expect(rewrite("/s/investing-for-beginners")).toBe("/s-anon/investing-for-beginners");
    expect(rewrite("/s/investing-for-beginners/sp500-cape")).toBe("/s-anon/investing-for-beginners/sp500-cape");
    expect(rewrite("/s/investing-for-beginners/sp500-cape?utm_source=x&_rsc=abc")).toBe("/s-anon/investing-for-beginners/sp500-cape");
    expect(rewrite("/s/investing-for-beginners", "HEAD")).toBe("/s-anon/investing-for-beginners");
  });

  it("not referral, code or form-answer links, /index, other methods, other paths or unsafe slugs", () => {
    for (const q of ["ref=abc", "ref=abc&c=course", "c=course", "code=SAVE", "contact=ok", "subscribed=ok"]) {
      expect(rewrite(`/s/site/page?${q}`), q).toBeNull();
    }
    expect(rewrite("/s/site/index")).toBeNull();
    // The site's own preview card is a route of app/s, not a page.
    expect(rewrite("/s/site/opengraph-image")).toBeNull();
    expect(rewrite("/s/site/page/opengraph-image")).toBeNull();
    expect(rewrite("/s/site/page", "POST")).toBeNull();
    for (const p of ["/s", "/s/", "/s/site/page/more", "/p/course", "/s/Site", "/s/site/pa%2Fge", "/s/..", "/s-anon/site", "/dashboard"]) {
      expect(rewrite(p), p).toBeNull();
    }
  });

  it("the cached copies aren't reachable directly", () => {
    expect(isSignedOutSitePath("/s-anon")).toBe(true);
    expect(isSignedOutSitePath("/s-anon/site/page")).toBe(true);
    expect(isSignedOutSitePath("/s-anonymous")).toBe(false);
    expect(isSignedOutSitePath("/s/site")).toBe(false);
  });
});

describe("the cached routes", () => {
  it("are rendered on first request, kept for 10 minutes, and fail rather than read the request", async () => {
    for (const mod of [anonLayout, anonIndex, anonPage]) {
      expect(mod.revalidate).toBe(600);
      expect(mod.dynamic).toBe("error");
      expect(await mod.generateStaticParams()).toEqual([]);
    }
  });

  it("render for the signed-out viewer only", () => {
    const dir = path.join(__dirname, "..", "app", "s-anon");
    const files = fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx"));
    expect(files.length).toBe(3);
    for (const f of files) {
      const source = fs.readFileSync(path.join(dir, f), "utf8");
      expect(source, f).not.toMatch(/\b(auth|cookies|headers|currentSiteViewer)\(|searchParams/);
      for (const call of source.match(/<(SiteFrame|SitePageArticle)\b[^>]*>/g) ?? []) expect(call, f).toContain("viewer={SIGNED_OUT_SITE_VIEWER}");
    }
  });

  it("forms on a signed-out page don't look up the user", async () => {
    state.authCalls = 0;
    const el: ReactElement = await compileSitePageMdx({ siteSlug: "promo", source: "<NotifyMe />\n\n<ContactForm />\n", pageSlug: "page", signedOut: true });
    const { prerender } = await import("react-dom/static");
    const out = await new Response((await prerender(el)).prelude).text();
    expect(state.authCalls).toBe(0);
    expect(out).toContain("data-notify-me");
    expect(out).toContain("data-contact-form");
    expect(out).not.toContain("student@example.com");
    expect(out.match(/name="email"/g)?.length).toBe(2);
    // Without JavaScript, the subscribe form brings the reader back to this page, not the site's home.
    expect(out).toContain('name="return" value="/s/promo/page"');

    // Per request, the same forms show the signed-in reader's address.
    const signedIn = await new Response((await prerender(await compileSitePageMdx({ siteSlug: "promo", source: "<NotifyMe />\n\n<ContactForm />\n", pageSlug: "page" }))).prelude).text();
    expect(state.authCalls).toBe(2);
    expect(signedIn).toContain("student@example.com");
  });
});
