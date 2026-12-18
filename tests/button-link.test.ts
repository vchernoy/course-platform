import { test } from "node:test";
import assert from "node:assert/strict";
import { safeButtonHref } from "../components/mdx/ButtonLink";

test("buttons link only to same-site paths, anchors and https", () => {
  assert.equal(safeButtonHref("#notify-me"), "#notify-me");
  assert.equal(safeButtonHref("#узнать-о-старте"), "#узнать-о-старте");
  assert.equal(safeButtonHref("#узнать о старте"), null);
  assert.equal(safeButtonHref("#"), null);
  assert.equal(safeButtonHref("/s/site/fund-fees"), "/s/site/fund-fees");
  assert.equal(safeButtonHref(" https://example.com/x "), "https://example.com/x");
  assert.equal(safeButtonHref("//evil.example"), null);
  assert.equal(safeButtonHref("javascript:alert(1)"), null);
  assert.equal(safeButtonHref("http://example.com"), null);
  assert.equal(safeButtonHref(undefined), null);
});
