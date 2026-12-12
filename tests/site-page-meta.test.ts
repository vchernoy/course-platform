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

test("description: text inside an active-md wrapper counts; calc programs inside it never do", () => {
  const src = "# Title\n\n````active-md\n```calc\ninput hsa_individual = 0 in 0..11\nx = hsa_individual * 2\n```\n\nIf you want to raise your **2026** contribution, start with payroll. Up to \\$3,000 a year.\n\nMore.\n````\n\nFooter";
  assert.equal(sitePageDescription(src), "If you want to raise your 2026 contribution, start with payroll. Up to $3,000 a year.");
  const calcFirst = "````active-md\nIntro text.\n\n```calc\nx = 1\n```\n````";
  assert.equal(sitePageDescription(calcFirst), "Intro text.");
  // A tilde or shorter fence never closes a longer backtick fence (CommonMark).
  assert.equal(sitePageDescription("````js\n```\nnot prose\n````\n\nProse."), "Prose.");
  assert.equal(sitePageDescription("snake_case_name stays"), "snake_case_name stays");
});
