import { afterAll, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubEnv("CP_SITE_MOUNTS", JSON.stringify({
    "/s/archive/home": "/s/investing/ru",
    "/s/archive/ru-fees": "/s/investing/ru/fees",
  }));
});

vi.mock("@/lib/site-page-load", () => ({
  loadSitePageForViewer: async (siteSlug: string, pageSlug: string) => ({
    site: {
      title: "Investing",
      navigation: [],
      visibility: "public",
      language: siteSlug === "other" ? undefined : "en",
      mountPages: siteSlug === "archive" ? { home: "index", index: "course" } : undefined,
      pages: { home: { language: "ru" }, "ru-fees": { language: "ru" }, members: { access: { kind: "members" } } },
    },
    view: { indexable: pageSlug !== "members" },
  }),
  sitePageSourceOrNull: () => "# Fees\n\nHow fees affect returns.",
}));

import { sitePageMetadata } from "@/components/site/site-routes";
import { SIGNED_OUT_SITE_VIEWER } from "@/lib/site-access";

afterAll(() => vi.unstubAllEnvs());

it.each([
  ["archive", "home", "/s/investing/ru", "ru_RU", "website"],
  ["archive", "ru-fees", "/s/investing/ru/fees", "ru_RU", "article"],
  ["investing", "fees", "/s/investing/fees", "en_US", "article"],
])("uses the public canonical path and content language for %s/%s", async (site, page, url, locale, type) => {
  const meta = await sitePageMetadata(site, page, SIGNED_OUT_SITE_VIEWER);
  expect(meta.alternates?.canonical).toBe(url);
  expect(meta.openGraph).toMatchObject({ url, locale, type });
});

it("does not advertise a restricted page to crawlers even when the viewer belongs to the team", async () => {
  const meta = await sitePageMetadata("investing", "members", { isTeam: true });
  expect(meta.alternates).toBeUndefined();
  expect(meta.openGraph?.url).toBeUndefined();
  expect(meta.robots).toEqual({ index: false, follow: false });
});

it("leaves the locale unset when the author has not declared the language", async () => {
  const meta = await sitePageMetadata("other", "fees", SIGNED_OUT_SITE_VIEWER);
  expect(meta.openGraph?.url).toBe("/s/other/fees");
  expect(meta.openGraph?.locale).toBeUndefined();
});
