import { afterAll, expect, it, vi } from "vitest";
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
import proxy from "../proxy";
import { parseRefCookie, REF_COOKIE } from "@/lib/referral-attribution";
import { contactPagePath } from "@/lib/contact";
import { sitePageHref } from "@/lib/no-access";
import { siteEntryHref } from "@/lib/site-access";
import { indexablePaths } from "@/lib/sitemap";
import { publicSitePath } from "@/lib/site-mount";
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
