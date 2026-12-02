import { test } from "node:test";
import assert from "node:assert/strict";
import { sitePageDescription, sitePageTitle } from "../lib/site-page-meta";
import type { SiteMeta } from "../lib/sites";

const site: SiteMeta = { title: "Investing for Beginners", navigation: [{ title: "The course", page: "index" }, { title: "About", page: "about" }] };

test("titles: menu title, else first heading, else site title or slug", () => {
  assert.equal(sitePageTitle(site, "about", "# Something else"), "About");
  assert.equal(sitePageTitle(site, "compound", "Intro\n\n# Compound *interest* calculator\n"), "Compound interest calculator");
  assert.equal(sitePageTitle(site, "compound", "no heading"), "compound");
  assert.equal(sitePageTitle(site, "index", "![x](../a.jpg)\n\nText"), "Investing for Beginners");
});

test("description: first prose paragraph, skipping images, fences, directives and lists", () => {
  const src = "![Hero](../assets/hero.jpg)\n\n:::ru\nРусский текст\n:::\n\n```calc\nx = 1\n```\n\n- a list\n\nA **live** online course for [people](/x) who want to start.\nSecond line.\n\nNext paragraph.";
  assert.equal(sitePageDescription(src), "A live online course for people who want to start. Second line.");
  assert.equal(sitePageDescription("# Only a heading"), undefined);
  const long = sitePageDescription("word ".repeat(80))!;
  assert.ok(long.length <= 161 && long.endsWith("…"));
});
