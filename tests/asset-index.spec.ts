import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assetFileKey,
  assetUsesOf,
  buildOfferingAssetIndex,
  buildSiteAssetIndex,
  clearAssetIndexCache,
  offeringAssetIndex,
  siteAssetIndex,
  type AssetIndex,
} from "../lib/asset-index";

/**
 * lib/asset-index.ts on a temp project (config/sources.yaml with one folder source), like
 * tests/content-check.spec.ts: each way a lesson or page can use an asset must be found.
 */
let project: string;
let cwd: { mockRestore: () => void };

const put = (rel: string, body: string) => {
  const file = path.join(project, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, "utf8");
};
const course = (rel: string, body: string) => put(`repo/content/offerings/course/${rel}`, body);
const site = (rel: string, body: string) => put(`repo/content/sites/blog/${rel}`, body);
const courseAsset = (rel: string) => path.join(project, "repo/content/offerings/course/assets", rel);
const siteAsset = (rel: string) => path.join(project, "repo/content/sites/blog/assets", rel);

const OFFERING = `title: Course
format: course
coverImage: assets/cover.png
modules:
  - slug: module-1
    title: One
    lessons:
      - slug: intro
        title: Intro
      - slug: more
        title: More
`;

/** The lessons and pages using a file, as "kind:name" strings; [] for an unused file. */
function usesOf(index: AssetIndex, file: string): string[] {
  return assetUsesOf(index, file).uses.map((u) => `${u.kind}:${"lesson" in u ? u.lesson : "module" in u ? u.module : "id" in u ? u.id : u.page}`);
}

const ASSETS = [
  "md-image.png", "md-link.pdf", "ref-image.png", "bare.png", "dot.png", "nested/deep.png", "course-image.png",
  "html-img.png", "html-a.pdf", "api-url.png", "full-url.png", "worksheet.pdf", "calc.md", "calc-image.png",
  "fence-image.png", "selftest.png", "live.png", "news.png", "cover.png", "yaml-url.png", "unused.png",
  "relative-html.png", "glossary.png",
];

beforeEach(() => {
  clearAssetIndexCache();
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asset-index-")));
  cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
  put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: repo\n");
  course("offering.yaml", OFFERING);
  course("glossary.yaml", "terms:\n  - term: Chart\n    definition: See /api/offering-assets/course/glossary.png\n");
  course("resources.yaml", "resources:\n  worksheet-1:\n    type: local\n    label: Worksheet\n    path: worksheet.pdf\n  web:\n    type: external\n    label: Web\n    url: https://example.com/\n");
  for (const a of ASSETS) put(`repo/content/offerings/course/assets/${a}`, a);
  site("site.yaml", "title: Blog\nvisibility: public\nnavigation:\n  - title: Home\n    page: index\n");
  for (const a of ["page.png", "page-link.pdf", "bare.png", "html.png", "calc.md", "unused.png", "home.png"]) put(`repo/content/sites/blog/assets/${a}`, a);
});

afterEach(() => {
  cwd.mockRestore();
  fs.rmSync(project, { recursive: true, force: true });
});

describe("offering asset index: each way a lesson uses a file", () => {
  beforeEach(() => {
    course(
      "module-1/intro.mdx",
      [
        "# Intro",
        "![md](../assets/md-image.png) and [a link](../assets/md-link.pdf).",
        "![by reference][pic]",
        "",
        "[pic]: ref-image.png",
        "",
        "![bare](bare.png) ![dot](./dot.png) ![nested](nested/deep.png)",
        '<CourseImage src="course-image.png" alt="x" />',
        '<img src="/api/offering-assets/course/html-img.png" alt="raw" />',
        '<a href="/api/offering-assets/course/html-a.pdf">raw link</a>',
        '<img src="relative-html.png" alt="relative to the page, not assets" />',
        "Plain text URL: /api/offering-assets/course/api-url.png.",
        "[full](https://platform.example.com/api/offering-assets/course/full-url.png)",
        '<ResourceLink assetId="worksheet-1" />',
        '<ResourceLink assetId="web" />',
        '<ActiveDocument source="../assets/calc.md" />',
        "",
        "````active-md",
        "```calc",
        "input x = 1",
        "```",
        "",
        "![in a calculator](../assets/fence-image.png)",
        "````",
        "",
        "```selftest",
        "questions:",
        "  - question: Which chart is /api/offering-assets/course/selftest.png?",
        "    answer: true",
        "```",
        "",
      ].join("\n")
    );
    course("assets/calc.md", "```calc\ninput y = 2\n```\n\n![chart](/api/offering-assets/course/calc-image.png)\n");
    course("module-1/more.mdx", "More.\n\n![md](../assets/md-image.png)\n");
    course("module-1/live.mdx", "Before the session: ![x](../assets/live.png)\n");
    course(
      "announcements.yaml",
      "announcements:\n  - id: news\n    date: 2026-01-01\n    title: News\n    body: |\n      ![n](../assets/news.png)\n"
    );
  });

  it("finds Markdown images and links (after the ../assets/ rewrite), by reference too", () => {
    const index = buildOfferingAssetIndex("course");
    expect(usesOf(index, courseAsset("md-image.png"))).toEqual(["lesson:intro", "lesson:more"]);
    expect(usesOf(index, courseAsset("md-link.pdf"))).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("ref-image.png"))).toEqual(["lesson:intro"]);
  });

  it("resolves bare image paths the way CourseImage does (under assets/)", () => {
    const index = buildOfferingAssetIndex("course");
    expect(usesOf(index, courseAsset("bare.png"))).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("dot.png"))).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("nested/deep.png"))).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("course-image.png"))).toEqual(["lesson:intro"]);
  });

  it("finds HTML in MDX and /api/offering-assets URLs anywhere; a raw relative <img> is not an asset", () => {
    const index = buildOfferingAssetIndex("course");
    expect(usesOf(index, courseAsset("html-img.png"))).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("html-a.pdf"))).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("api-url.png"))).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("full-url.png"))).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("relative-html.png"))).toEqual([]);
  });

  it("finds ResourceLink (resources.yaml local rows)", () => {
    expect(usesOf(buildOfferingAssetIndex("course"), courseAsset("worksheet.pdf"))).toEqual(["lesson:intro"]);
  });

  it("finds an ActiveDocument file, the images inside it and inside active-md blocks", () => {
    const index = buildOfferingAssetIndex("course");
    expect(usesOf(index, courseAsset("calc.md"))).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("calc-image.png"))).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("fence-image.png"))).toEqual(["lesson:intro"]);
  });

  it("finds asset URLs in self-tests", () => {
    expect(usesOf(buildOfferingAssetIndex("course"), courseAsset("selftest.png"))).toEqual(["lesson:intro"]);
  });

  it("indexes live-session notes and announcements", () => {
    const index = buildOfferingAssetIndex("course");
    expect(usesOf(index, courseAsset("live.png"))).toEqual(["live-note:module-1"]);
    expect(usesOf(index, courseAsset("news.png"))).toEqual(["announcement:news"]);
  });

  it("leaves unused files and offering-wide files unrestricted", () => {
    const index = buildOfferingAssetIndex("course");
    expect(assetUsesOf(index, courseAsset("unused.png")).restricted).toBe(false);
    expect(assetUsesOf(index, courseAsset("md-image.png")).restricted).toBe(true);
    // The cover (offering.yaml) and a file named in glossary.yaml show outside any lesson.
    course("module-1/more.mdx", "![cover](../assets/cover.png) ![g](../assets/glossary.png)\n");
    const again = buildOfferingAssetIndex("course");
    expect(usesOf(again, courseAsset("cover.png"))).toEqual(["lesson:more"]);
    expect(assetUsesOf(again, courseAsset("cover.png")).restricted).toBe(false);
    expect(assetUsesOf(again, courseAsset("glossary.png")).restricted).toBe(false);
  });

  it("keys files by identity: a symlink inside assets/ is the same file", () => {
    fs.symlinkSync(courseAsset("md-link.pdf"), courseAsset("alias.pdf"));
    const index = buildOfferingAssetIndex("course");
    expect(assetFileKey(courseAsset("alias.pdf"))).toBe(assetFileKey(courseAsset("md-link.pdf")));
    expect(usesOf(index, courseAsset("alias.pdf"))).toEqual(["lesson:intro"]);
  });

  it("scans a lesson that doesn't parse as text, so its files still count as used", () => {
    course("module-1/more.mdx", "Broken {expression\n\n![x](bare.png) <CourseImage src=\"dot.png\" />\n");
    const index = buildOfferingAssetIndex("course");
    expect(usesOf(index, courseAsset("bare.png"))).toContain("lesson:more");
    expect(usesOf(index, courseAsset("dot.png"))).toContain("lesson:more");
  });

  it("throws when the index can't be complete (broken resources.yaml)", () => {
    course("resources.yaml", "resources: [not a mapping]\n");
    expect(() => buildOfferingAssetIndex("course")).toThrow();
  });

  it("caches the index and rebuilds it when a lesson changes", () => {
    const first = offeringAssetIndex("course");
    expect(offeringAssetIndex("course")).toBe(first);
    expect(usesOf(first, courseAsset("unused.png"))).toEqual([]);
    course("module-1/more.mdx", "Now with ![u](../assets/unused.png), a longer file.\n");
    const second = offeringAssetIndex("course");
    expect(second).not.toBe(first);
    expect(usesOf(second, courseAsset("unused.png"))).toEqual(["lesson:more"]);
  });
});

describe("site asset index", () => {
  beforeEach(() => {
    site("pages/index.mdx", "Welcome ![home](../assets/home.png)\n");
    site(
      "pages/post.mdx",
      [
        "![p](../assets/page.png) [file](../assets/page-link.pdf) ![bare](bare.png)",
        '<img src="/api/site-assets/blog/html.png" alt="" />',
        '<ActiveDocument source="../assets/calc.md" />',
        "",
      ].join("\n")
    );
  });

  it("finds each page's images, links, SiteImage paths and calculator files", () => {
    const index = buildSiteAssetIndex("blog");
    expect(usesOf(index, siteAsset("home.png"))).toEqual(["page:index"]);
    for (const f of ["page.png", "page-link.pdf", "bare.png", "html.png", "calc.md"]) {
      expect(usesOf(index, siteAsset(f))).toEqual(["page:post"]);
    }
    expect(assetUsesOf(index, siteAsset("unused.png")).restricted).toBe(false);
  });

  it("treats files named in site.yaml as site-wide", () => {
    site("site.yaml", "title: Blog\nvisibility: public\n# logo: /api/site-assets/blog/page.png\nnavigation:\n  - title: Home\n    page: index\n");
    expect(assetUsesOf(siteAssetIndex("blog"), siteAsset("page.png")).restricted).toBe(false);
  });

  it("throws for a broken site.yaml", () => {
    site("site.yaml", "title: [\n");
    expect(() => buildSiteAssetIndex("blog")).toThrow();
  });
});
