import { afterAll, expect, it, vi } from "vitest";
import { unstable_doesMiddlewareMatch as proxyRuns } from "next/experimental/testing/server";
import { NextRequest, type NextResponse } from "next/server";

const state = vi.hoisted(() => {
  vi.stubEnv("CP_SITE_MOUNTS", JSON.stringify({
    "/s/old": "/s/investing/ru/course",
    "/s/old/home": "/s/investing/ru",
    "/s/old/ru-fees": "/s/investing/ru/fees",
  }));
  vi.stubEnv("REFERRAL_SECRET", "site-mount-test");
  return { userId: "" };
});
vi.mock("@clerk/nextjs/server", () => ({
  clerkMiddleware: (handler: (auth: unknown, req: NextRequest) => Promise<NextResponse>) =>
    (req: NextRequest) => handler(async () => ({ userId: state.userId }), req),
  createRouteMatcher: () => () => false,
}));
import proxy, { config } from "../proxy";
import { parseRefCookie, REF_COOKIE } from "@/lib/referral-attribution";
import { platformOrigin } from "@/lib/brand";
import { contactPagePath } from "@/lib/contact";
import { sitePageHref } from "@/lib/no-access";
import { siteEntryHref } from "@/lib/site-access";
import { outsideCanonical } from "@/lib/site-canonical";
import { indexablePaths } from "@/lib/sitemap";
import { publicFeedPath, publicSitePath, publishedMount } from "@/lib/site-mount";
afterAll(() => vi.unstubAllEnvs());

const origin = "https://example.org";
function request(path: string) {
  return (proxy as unknown as (r: NextRequest) => Promise<NextResponse | undefined>)(new NextRequest(origin + path));
}
const rewrite = async (path: string) => (await request(path))?.headers.get("x-middleware-rewrite");

it("passes the original site and page to existing route handlers and keeps exact query parameters", async () => {
  state.userId = "";
  expect(await rewrite("/s/investing/ru")).toBe(origin + "/s-anon/old/home");
  expect(await rewrite("/s/investing/ru/fees?a=1&a=2")).toBe(origin + "/s-anon/old/ru-fees?a=1&a=2");
  expect(await rewrite("/s/investing/ru/course")).toBe(origin + "/s-anon/old");
  for (const q of ["contact=ok", "subscribed=ok", "code=abc", "ref=abc", "c=course"]) {
    expect(await rewrite("/s/investing/ru/course?" + q)).toBe(origin + "/s/old?" + q);
  }
  expect(await rewrite("/s/investing/ru/missing")).toBeUndefined();
  expect((await request("/s-anon/old/home"))?.status).toBe(404);
  state.userId = "signed-in";
  expect(await rewrite("/s/investing/ru/fees")).toBe(origin + "/s/old/ru-fees");
});

it("serves a mounted section's feed from its original site, for every reader", async () => {
  for (const userId of ["", "signed-in"]) {
    state.userId = userId;
    expect(await rewrite("/s/investing/ru/feed.xml")).toBe(origin + "/s/old/feed.xml");
    // Not a section: a page's path, another site's section, the parent's own feed.
    for (const path of ["/s/investing/fees/feed.xml", "/s/other/ru/feed.xml", "/s/investing/feed.xml"]) {
      expect(await rewrite(path), path).toBeUndefined();
    }
  }
  const meta = { mount: "investing/ru", mountPages: { home: "index", index: "course" } };
  expect(publicFeedPath("old", meta)).toBe("/s/investing/ru/feed.xml");
  expect(publicFeedPath("investing", {})).toBe("/s/investing/feed.xml");
  // Mounted, but its pages weren't public at build time: the original address.
  expect(publicFeedPath("quiet", meta)).toBe("/s/quiet/feed.xml");
});

it("follows a mount only while it is published", () => {
  const meta = { mount: "investing/ru", mountPages: { home: "index", index: "course" } };
  expect(publishedMount("old", meta)).toBe(meta);
  // The parent was broken at build time (lib/build-site-mounts.ts): the site's own addresses.
  expect(publishedMount("quiet", meta)).toEqual({});
  expect(publishedMount("investing", {})).toEqual({});
  expect(publicSitePath("quiet", "home")).toBe("/s/quiet/home");
});

it("knows a mounted page's own address in every form", () => {
  const base = platformOrigin();
  const other = (canonical: string) => {
    const meta = { title: "Site", navigation: [], mount: "investing/ru", mountPages: { home: "index", index: "course" }, pages: { index: { canonical } } };
    return outsideCanonical("old", "index", meta);
  };
  for (const own of ["/s/investing/ru/course", "/s/investing/ru/course/", "/s/old", "/s/old/"]) expect(other(base + own), own).toBeUndefined();
  for (const page of ["/s/investing/ru", "/s/old/home", "/s/investing/course"]) expect(other(base + page), page).toBe(base + page);
});

it("runs on a mounted feed's address, and still not on files", () => {
  const runs = (url: string) => proxyRuns({ config, nextConfig: {}, url });
  expect(runs("/s/investing/ru/feed.xml")).toBe(true);
  expect(runs("/s/investing/ru/fees")).toBe(true);
  for (const url of ["/s/investing/feed.xml", "/s/investing/ru/feedxxml", "/s/a/b/c/feed.xml", "/sitemap.xml"]) {
    expect(runs(url), url).toBe(url.endsWith("feedxxml"));
  }
});

it("uses the same signed attribution key and public return path as existing course links", async () => {
  const q = "?ref=user_1234567890.1234567890123456&c=investing-next";
  const result = await request("/s/investing/ru/course" + q);
  expect(result?.headers.get("x-middleware-rewrite")).toBe(origin + "/s/old" + q);
  expect(parseRefCookie(result?.cookies.get(REF_COOKIE)?.value)[0]?.offering).toBe("old/index:investing-next");
  expect(sitePageHref({ site: "old", page: "index" })).toBe("/s/investing/ru/course");
  expect(contactPagePath("old", "index")).toBe("/s/investing/ru/course");
});

it("lists only canonical links and keeps the publication homepage separate from the course", () => {
  const meta = { title: "Site", visibility: "public" as const, navigation: [], mount: "investing/ru", mountPages: { home: "index", index: "course" } };
  expect(siteEntryHref("old", meta, 0)).toBe("/s/investing/ru");
  expect(publicSitePath("investing", "fees")).toBe("/s/investing/fees");
  expect(indexablePaths({ offerings: [], sites: [{ slug: "old", meta, pages: ["index", "home", "ru-fees"] }] }, 0))
    .toEqual(["/", "/s/investing/ru/course", "/s/investing/ru", "/s/investing/ru/fees"]);
});
