import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { siteSignInHref, sitePageOfPath } from "../components/site/SiteAccountLink";

describe("site header account link", () => {
  it("finds the page of a site path", () => {
    assert.equal(sitePageOfPath("promo", "/s/promo"), "index");
    assert.equal(sitePageOfPath("promo", "/s/promo/"), "index");
    assert.equal(sitePageOfPath("promo", "/s/promo/fund-fees"), "fund-fees");
  });

  it("signs in back to the same page, query included (a referral link keeps its ref)", () => {
    assert.equal(siteSignInHref("/s/promo", ""), "/sign-in?redirect_url=%2Fs%2Fpromo");
    assert.equal(siteSignInHref("/s/promo", "ref=abc&c=course"), `/sign-in?redirect_url=${encodeURIComponent("/s/promo?ref=abc&c=course")}`);
  });

  it("never sends sign-in to another site", () => {
    assert.equal(siteSignInHref("//evil.example/x", ""), "/sign-in");
  });
});
