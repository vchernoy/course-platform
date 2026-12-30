/**
 * A page the admin creates is hidden (`draft: true`) until an owner opens it: nobody but the site's
 * team can see it, or learn that it exists, anywhere. The same page is then opened, to show that each
 * check looks at the right place.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReactElement, ReactNode } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", async (orig) => ({ ...(await orig<object>()), usePathname: () => "/s/promo", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/site-viewer", () => ({ currentSiteViewer: async () => ({ isTeam: false }) }));

import { planCreateSitePage, planHideSitePage } from "@/lib/admin-site-page-crud";
import { buildSiteMounts } from "@/lib/build-site-mounts";
import { writeContentChanges, type ContentPlan } from "@/lib/drafts/content-changes";
import { SIGNED_OUT_SITE_VIEWER, type SiteViewer } from "@/lib/site-access";
import { siteFeedXml } from "@/lib/site-feed";
import { loadSitePageForViewer } from "@/lib/site-page-load";
import { deployedIndexablePaths } from "@/lib/sitemap";
import { SiteFrame } from "@/components/site/site-routes";
import { createSiteArticlePreviews } from "@/components/mdx/SiteArticlePreviews";

const cwd = process.cwd();
let dir: string;
const put = (file: string, body: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), body);
};
const write = (plan: ContentPlan) => {
  expect(plan.ok).toBe(true);
  if (plan.ok) expect(writeContentChanges(path.join(dir, "content/sites/promo"), plan.changes)).toEqual({ ok: true });
};
async function html(el: ReactElement | Promise<ReactElement>): Promise<string> {
  const { prerender } = await import("react-dom/static");
  return new Response((await prerender(await el)).prelude).text();
}
/** The frame's HTML and the data it hands to its client components. */
async function frame(viewer: SiteViewer): Promise<string> {
  const el = await SiteFrame({ siteSlug: "promo", viewer, children: null as ReactNode });
  const seen = new WeakSet<object>();
  return (await html(el)) + JSON.stringify(el.props, (_k, v: unknown) => (typeof v === "object" && v !== null ? (seen.has(v) ? undefined : (seen.add(v), v)) : v));
}

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hidden-page-")));
  put("config/sources.yaml", "customers:\n  - id: demo\n    sources: [{self: true}]\n");
  put("content/sites/promo/site.yaml", "title: Promo\nvisibility: public\nnavigation:\n  - { title: Articles, page: index }\npages: {}\n");
  put("content/sites/promo/pages/index.mdx", "# Promo\n\nHello.\n");
  process.chdir(dir);
  write(planCreateSitePage(dir, "promo", { title: "Secret plan", slug: "secret-plan", addToNavigation: true }));
  // Even with everything an article has: a date and a place in the library.
  const file = path.join(dir, "content/sites/promo/site.yaml");
  fs.writeFileSync(file, `${fs.readFileSync(file, "utf8").replace("draft: true", "draft: true\n    date: 2027-01-01")}articleNavigation: { index: index, pages: [secret-plan] }\n`);
});
afterAll(() => {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

const row = async () => {
  const { ArticleRow } = createSiteArticlePreviews("promo");
  const el = ArticleRow({ page: "secret-plan", title: "Secret plan" });
  return el ? html(el) : "";
};

/** Every place a visitor could meet the page. */
async function places(): Promise<Record<string, boolean>> {
  const names = (text: string) => /secret-plan|Secret plan/.test(text);
  const mounts = buildSiteMounts();
  return {
    "its address": (await loadSitePageForViewer("promo", "secret-plan", SIGNED_OUT_SITE_VIEWER)) !== null,
    "its address, signed in": (await loadSitePageForViewer("promo", "secret-plan", { isTeam: false, email: "reader@example.com" })) !== null,
    "the menu and the header": names(await frame(SIGNED_OUT_SITE_VIEWER)),
    "the sitemap": names(deployedIndexablePaths(Date.now()).join(" ")),
    "the RSS feed": names(siteFeedXml("promo", Date.now()) ?? ""),
    "an article list": names(await row()),
    "public addresses": names(JSON.stringify(mounts)),
  };
}

describe("a page created in the admin", () => {
  it("is nowhere for visitors until an owner opens it; the team sees it, marked", async () => {
    expect(await places()).toEqual({
      "its address": false,
      "its address, signed in": false,
      "the menu and the header": false,
      "the sitemap": false,
      "the RSS feed": false,
      "an article list": false,
      "public addresses": false,
    });
    const team = { isTeam: true, email: "owner@example.com" };
    expect((await loadSitePageForViewer("promo", "secret-plan", team))?.ownLabel).toBe("Draft");
    expect(await frame(team)).toContain("Secret plan");

    write(planHideSitePage(dir, "promo", "secret-plan", false));
    expect(await places()).toEqual({
      "its address": true,
      "its address, signed in": true,
      "the menu and the header": true,
      "the sitemap": true,
      "the RSS feed": true,
      "an article list": true,
      "public addresses": false,
    });
  });
});

it("offers the style picker beside sign-in on the cached public site", async () => {
  const markup = await html(SiteFrame({ siteSlug: "promo", viewer: SIGNED_OUT_SITE_VIEWER, children: null }));
  expect(markup).toContain('data-site-account="sign-in"');
  expect(markup).toContain('aria-label="Appearance and density"');
  expect(markup).toContain('value="contrast"');
});
