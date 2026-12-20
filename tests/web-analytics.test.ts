import { describe, it } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { ANALYTICS_BOOT_SCRIPT, analyticsBeforeSend, webAnalyticsEnabled } from "../lib/web-analytics";

const pv = (url: string) => ({ type: "pageview", url });

describe("Vercel Web Analytics (lib/web-analytics.ts)", () => {
  it("drops admin, sign-in, sign-up and API pages", () => {
    for (const p of ["/admin", "/admin/offerings/x/enrollments", "/sign-in", "/sign-up/verify", "/api/subscribe"]) {
      assert.equal(analyticsBeforeSend(pv(`https://activepress.app${p}`)), null, p);
    }
    assert.ok(analyticsBeforeSend(pv("https://activepress.app/administrivia")));
  });

  it("keeps only discount codes and utm tags in the URL", () => {
    const out = analyticsBeforeSend(pv("https://activepress.app/p/spring?ref=abc.def&code=WINTER10&utm_source=fb&redirect_url=%2Fx&via=signin#top"));
    assert.equal(out?.url, "https://activepress.app/p/spring?code=WINTER10&utm_source=fb");
    assert.equal(analyticsBeforeSend(pv("https://activepress.app/s/site?email=a%40b.com"))?.url, "https://activepress.app/s/site");
  });

  it("the browser copy behaves the same: the boot script queues the same filter", () => {
    const queue: unknown[][] = [];
    const window: Record<string, unknown> = {};
    vm.runInNewContext(ANALYTICS_BOOT_SCRIPT, { window, URL });
    for (const args of (window.vaq as unknown[][]) ?? []) queue.push(args);
    assert.equal(queue.length, 1);
    assert.equal(queue[0]![0], "beforeSend");
    const fn = queue[0]![1] as typeof analyticsBeforeSend;
    assert.equal(fn(pv("https://activepress.app/admin")), null);
    const article = "https://activepress.app/s/investing/fees";
    assert.equal(fn(pv(article + "?income=90000&inputs=private#state=2.payload"))?.url, article);
    assert.equal(fn(pv("https://activepress.app/p/x?ref=1&code=A1B2"))?.url, "https://activepress.app/p/x?code=A1B2");
  });

  it("only on the production deployment, and can be turned off", () => {
    assert.equal(webAnalyticsEnabled({ VERCEL_ENV: "production" }), true);
    assert.equal(webAnalyticsEnabled({ VERCEL_ENV: "preview" }), false);
    assert.equal(webAnalyticsEnabled({}), false);
    assert.equal(webAnalyticsEnabled({ VERCEL_ENV: "production", WEB_ANALYTICS: "off" }), false);
  });
});
