import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSiteAssetHref,
  safeSiteAssetFilePath,
} from "../lib/site-assets";

describe("buildSiteAssetHref", () => {
  it("encodes path segments", () => {
    assert.equal(
      buildSiteAssetHref("demo-site", "foo/bar baz.png"),
      "/api/site-assets/demo-site/foo/bar%20baz.png"
    );
  });

  it("passes through http(s) and absolute paths", () => {
    assert.equal(buildSiteAssetHref("demo-site", "https://example.com/x.png"), "https://example.com/x.png");
    assert.equal(buildSiteAssetHref("demo-site", "/static/x.png"), "/static/x.png");
  });
});

describe("safeSiteAssetFilePath", () => {
  it("returns null for invalid site slug", () => {
    assert.equal(safeSiteAssetFilePath("../bad", ["x.png"]), null);
  });

  it("returns null for traversal segment", () => {
    assert.equal(safeSiteAssetFilePath("demo-site", ["..", "x"]), null);
  });
});
