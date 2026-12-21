/**
 * Values content passes to MDX components: classes on manual anchors, and video ids by provider.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Anchor } from "../components/mdx/Anchor";
import { AnchorBlock } from "../components/mdx/AnchorBlock";
import { VideoPlayer } from "../components/mdx/VideoPlayer";
import { allowedClassNames } from "../lib/mdx-class-allowlist";

const render = (props: Parameters<typeof VideoPlayer>[0]) => renderToStaticMarkup(createElement(VideoPlayer, props));

describe("classes on manual anchors", () => {
  it("allowedClassNames keeps only listed classes", () => {
    assert.equal(allowedClassNames("a b c", ["b", "c", "z"]), "b c");
    assert.equal(allowedClassNames("  a   b ", ["a", "b"]), "a b");
    assert.equal(allowedClassNames("a", []), "");
    assert.equal(allowedClassNames(undefined, ["a"]), "");
    assert.equal(allowedClassNames(5, ["a"]), "");
  });

  it("Anchor and AnchorBlock drop classes from content (none are allowed today)", () => {
    const span = renderToStaticMarkup(createElement(Anchor, { id: "five-year-rule", className: "fixed inset-0 z-50 bg-red-500" }, "x"));
    assert.equal(span, '<span id="five-year-rule" class="">x</span>');
    const block = renderToStaticMarkup(createElement(AnchorBlock, { id: "roth-clock", className: "fixed inset-0 z-50" }, "x"));
    assert.ok(!block.includes("fixed") && !block.includes("z-50"));
    assert.ok(block.includes('id="roth-clock"'));
    const bad = renderToStaticMarkup(createElement(Anchor, { id: "Bad Id", className: "fixed" }, "x"));
    assert.ok(!bad.includes("fixed"));
  });

  it("still renders without a className", () => {
    assert.ok(renderToStaticMarkup(createElement(Anchor, { id: "a1" }, "x")).includes('id="a1"'));
  });
});

describe("Vimeo ids", () => {
  it("accepts a numeric id, with or without an unlisted hash", () => {
    assert.ok(render({ provider: "vimeo", videoId: "76979871" }).includes('src="https://player.vimeo.com/video/76979871"'));
    assert.ok(render({ provider: "vimeo", videoId: " 76979871 ", privacyHash: "abc123DEF" }).includes('src="https://player.vimeo.com/video/76979871?h=abc123DEF"'));
  });

  it("shows an error box, no iframe, for anything else", () => {
    for (const videoId of ["", "abc", "123/../../x", "123?autoplay=1", "123 456", "https://evil.example/x", "12:abc", "1".repeat(40)]) {
      const html = render({ provider: "vimeo", videoId });
      assert.ok(!html.includes("<iframe"), videoId);
      assert.ok(html.includes('data-content-error="VideoPlayer"'), videoId);
    }
    for (const privacyHash of ["a&b=1", "a b", "../x", "x".repeat(65)]) {
      const html = render({ provider: "vimeo", videoId: "123", privacyHash });
      assert.ok(!html.includes("<iframe"), privacyHash);
    }
  });
});

describe("Cloudflare Stream ids", () => {
  const id = "0123456789abcdef0123456789abcdef";

  it("accepts 32 hex digits", () => {
    assert.ok(render({ provider: "cloudflare", playbackId: id }).includes(`src="https://iframe.videodelivery.net/${id}"`));
    assert.ok(render({ provider: "cloudflare", playbackId: ` ${id.toUpperCase()} ` }).includes("<iframe"));
  });

  it("shows an error box, no iframe, for anything else", () => {
    for (const playbackId of ["", "abc", `${id}0`, id.slice(1), `${id.slice(0, 31)}g`, "x/../y", `${id}/iframe?x=1`, "evil.example/x"]) {
      const html = render({ provider: "cloudflare", playbackId });
      assert.ok(!html.includes("<iframe"), playbackId);
      assert.ok(html.includes('data-content-error="VideoPlayer"'), playbackId);
    }
  });
});
