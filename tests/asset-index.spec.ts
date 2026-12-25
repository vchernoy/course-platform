import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASSET_INDEX_FILE,
  assetKey,
  assetUsesOf,
  buildAllAssetIndexes,
  buildOfferingAssetIndex,
  buildSiteAssetIndex,
  clearAssetIndexCache,
  invalidateAssetIndex,
  offeringAssetIndex,
  RUNTIME_RECHECK_MS,
  serializeAssetIndex,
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

/** The `assets/` folder a test file is in. */
const assetsDirOf = (file: string) => file.slice(0, file.lastIndexOf(`${path.sep}assets${path.sep}`) + `${path.sep}assets`.length);
const lookup = (index: AssetIndex, file: string) => assetUsesOf(index, assetsDirOf(file), file);

/** The lessons and pages using a file, as "kind:name" strings; [] for an unused file. */
function usesOf(index: AssetIndex, file: string): string[] {
  return lookup(index, file).uses.map((u) => `${u.kind}:${"lesson" in u ? u.lesson : "module" in u ? u.module : "id" in u ? u.id : u.page}`);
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

  it("finds ResourceLink external rows whose URL is this offering's asset API, on any host", () => {
    course(
      "resources.yaml",
      [
        "resources:",
        "  answers:",
        "    type: external",
        "    label: Answers",
        "    url: https://cdn.example.net/api/offering-assets/course/unused.png",
        "  dotted:",
        "    type: external",
        "    label: Dotted",
        "    url: https://example.com/api/offering-assets/course/x/../nested/deep.png?download=1",
        "  other:",
        "    type: external",
        "    label: Other course",
        "    url: https://example.com/api/offering-assets/other/bare.png",
        "",
      ].join("\n"),
    );
    course("module-1/more.mdx", '<ResourceLink assetId="answers" />\n\n<ResourceLink assetId={"dotted"} />\n\n<ResourceLink assetId="other" />\n');
    const index = buildOfferingAssetIndex("course");
    expect(usesOf(index, courseAsset("unused.png"))).toEqual(["lesson:more"]);
    expect(usesOf(index, courseAsset("nested/deep.png"))).toContain("lesson:more");
    expect(usesOf(index, courseAsset("bare.png"))).not.toContain("lesson:more");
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
    expect(lookup(index, courseAsset("unused.png")).restricted).toBe(false);
    expect(lookup(index, courseAsset("md-image.png")).restricted).toBe(true);
    // The cover (offering.yaml) and a file named in glossary.yaml show outside any lesson.
    course("module-1/more.mdx", "![cover](../assets/cover.png) ![g](../assets/glossary.png)\n");
    const again = buildOfferingAssetIndex("course");
    expect(usesOf(again, courseAsset("cover.png"))).toEqual(["lesson:more"]);
    expect(lookup(again, courseAsset("cover.png")).restricted).toBe(false);
    expect(lookup(again, courseAsset("glossary.png")).restricted).toBe(false);
  });

  it("keys files by real path: a symlink inside assets/ is the same file", () => {
    fs.symlinkSync(courseAsset("md-link.pdf"), courseAsset("alias.pdf"));
    const index = buildOfferingAssetIndex("course");
    expect(assetKey(assetsDirOf(courseAsset("x")), courseAsset("alias.pdf"))).toBe("md-link.pdf");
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

  it("caches the index and rebuilds it when a lesson changes (checked every couple of seconds)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    const first = offeringAssetIndex("course");
    expect(offeringAssetIndex("course")).toBe(first);
    expect(usesOf(first, courseAsset("unused.png"))).toEqual([]);
    course("module-1/more.mdx", "Now with ![u](../assets/unused.png), a longer file.\n");
    // Within the recheck interval the folder isn't walked again.
    expect(offeringAssetIndex("course")).toBe(first);
    vi.setSystemTime(new Date(Date.now() + RUNTIME_RECHECK_MS + 1));
    const second = offeringAssetIndex("course");
    vi.useRealTimers();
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
    expect(lookup(index, siteAsset("unused.png")).restricted).toBe(false);
  });

  it("treats files named in site.yaml as site-wide", () => {
    site("site.yaml", "title: Blog\nvisibility: public\n# logo: /api/site-assets/blog/page.png\nnavigation:\n  - title: Home\n    page: index\n");
    expect(lookup(siteAssetIndex("blog"), siteAsset("page.png")).restricted).toBe(false);
  });

  it("keeps conservative restrictions on literal references and malformed MDX after the display rewrite fix", () => {
    site("pages/post.mdx", '```python\nprint("[literal](../assets/unused.png)")\n```\n\n[actual](../assets/page-link.pdf)');
    expect(lookup(buildSiteAssetIndex("blog"), siteAsset("unused.png")).restricted).toBe(true);
    expect(usesOf(buildSiteAssetIndex("blog"), siteAsset("page-link.pdf"))).toEqual(["page:post"]);
    site("pages/post.mdx", "{ broken MDX\n\n[actual](../assets/page-link.pdf)");
    expect(usesOf(buildSiteAssetIndex("blog"), siteAsset("page-link.pdf"))).toEqual(["page:post"]);
  });

  it("throws for a broken site.yaml", () => {
    site("site.yaml", "title: [\n");
    expect(() => buildSiteAssetIndex("blog")).toThrow();
  });
});

describe("MDX expressions and ESM: every string in them that names a file counts (fail closed)", () => {
  beforeEach(() => {
    for (const f of ["expr.png", "cond.png", "esm.png", "tpl-image.png", "not-used.png"]) put(`repo/content/offerings/course/assets/${f}`, f);
    course("assets/tpl.md", "![in the calculator](/api/offering-assets/course/tpl-image.png)\n");
    course("module-1/more.mdx", "Hi\n");
  });

  it("finds src={…}, {cond && <CourseImage …/>} and components defined in ESM", () => {
    course(
      "module-1/intro.mdx",
      [
        'export const Chart = () => <CourseImage src="esm.png" alt="" />',
        "",
        '<CourseImage src={"expr.png"} alt="" />',
        "",
        '{true && <CourseImage src="cond.png" alt="" />}',
        "",
        "<Chart />",
        "",
      ].join("\n")
    );
    const index = buildOfferingAssetIndex("course");
    for (const f of ["expr.png", "cond.png", "esm.png"]) expect(usesOf(index, courseAsset(f)), f).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("not-used.png"))).toEqual([]);
  });

  it("finds ResourceLink assetId={…} and ActiveDocument source={`…`} with the calculator's own images", () => {
    course("module-1/intro.mdx", '<ResourceLink assetId={"worksheet-1"} />\n\n<ActiveDocument source={`../assets/tpl.md`} />\n');
    const index = buildOfferingAssetIndex("course");
    expect(usesOf(index, courseAsset("worksheet.pdf"))).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("tpl.md"))).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("tpl-image.png"))).toEqual(["lesson:intro"]);
  });

  it("does the same on site pages", () => {
    site("pages/index.mdx", "Hi\n");
    site("pages/post.mdx", '{true && <img src="page.png" alt="" />}\n\nexport const B = () => <img src={`html.png`} />\n');
    const index = buildSiteAssetIndex("blog");
    expect(usesOf(index, siteAsset("page.png"))).toEqual(["page:post"]);
    expect(usesOf(index, siteAsset("html.png"))).toEqual(["page:post"]);
  });
});

describe("no silent drops", () => {
  beforeEach(() => {
    course("module-1/intro.mdx", "Hi\n");
    course("module-1/more.mdx", "Hi\n");
  });

  it("throws for a broken announcements.yaml, so a draft announcement's files can't count as unused", () => {
    course("announcements.yaml", "announcements:\n  - id: Not A Valid Id\n    title: x\n");
    expect(() => buildOfferingAssetIndex("course")).toThrow();
  });

  it("indexes what a calculator file names even when the page refuses the file (too large)", () => {
    course("module-1/intro.mdx", '<ActiveDocument source="../assets/calc.md" />\n');
    course("assets/calc.md", `![x](/api/offering-assets/course/calc-image.png)\n\n${"x".repeat(200 * 1024)}\n`);
    expect(usesOf(buildOfferingAssetIndex("course"), courseAsset("calc-image.png"))).toEqual(["lesson:intro"]);
  });
});

/** This repository as the source (self), as on a deployment; folder sources build at runtime. */
function selfSourceProduction() {
  course("module-1/intro.mdx", "![d](../assets/md-image.png)\n");
  course("module-1/more.mdx", "Hi\n");
  site("pages/index.mdx", "Hi\n");
  fs.cpSync(path.join(project, "repo/content"), path.join(project, "content"), { recursive: true });
  put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - self: true\n");
  vi.stubEnv("NODE_ENV", "production");
}
const selfAsset = (rel: string) => path.join(project, "content/offerings/course/assets", rel);

describe("self-hosted production: the admin publishes to disk, so the index follows the files", () => {
  beforeEach(() => {
    selfSourceProduction();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("ignores a build's index file and rebuilds when a lesson changes", () => {
    put(ASSET_INDEX_FILE, JSON.stringify(buildAllAssetIndexes((c) => (c === "offerings" ? ["course"] : ["blog"])).file));
    const first = offeringAssetIndex("course");
    expect(usesOf(first, selfAsset("unused.png"))).toEqual([]);
    put("content/offerings/course/module-1/more.mdx", "Published ![u](../assets/unused.png) from the admin.\n");
    vi.setSystemTime(new Date(Date.now() + RUNTIME_RECHECK_MS + 1));
    expect(usesOf(offeringAssetIndex("course"), selfAsset("unused.png"))).toEqual(["lesson:more"]);
  });

  it("rebuilds right away after a publish invalidates it", () => {
    const first = offeringAssetIndex("course");
    put("content/offerings/course/module-1/more.mdx", "Published ![u](../assets/unused.png) from the admin.\n");
    expect(offeringAssetIndex("course")).toBe(first); // within the recheck interval
    invalidateAssetIndex("offerings", "course");
    expect(usesOf(offeringAssetIndex("course"), selfAsset("unused.png"))).toEqual(["lesson:more"]);
    const page = siteAssetIndex("blog");
    put("content/sites/blog/pages/new.mdx", "![b](../assets/bare.png)\n");
    invalidateAssetIndex("sites", "blog");
    expect(siteAssetIndex("blog")).not.toBe(page);
    expect(usesOf(siteAssetIndex("blog"), path.join(project, "content/sites/blog/assets/bare.png"))).toEqual(["page:new"]);
  });
});

describe("the build's index (production on Vercel, content fixed for the deployment)", () => {
  beforeEach(() => {
    selfSourceProduction();
    vi.stubEnv("VERCEL", "1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const writeIndexFile = () => {
    const { file } = buildAllAssetIndexes((collection) => (collection === "offerings" ? ["course"] : ["blog"]));
    put(ASSET_INDEX_FILE, JSON.stringify(file));
    return file;
  };

  it("loads generated/asset-index.json and never rebuilds from the content", () => {
    const file = writeIndexFile();
    expect(file.failed).toEqual([]);
    expect(Object.keys(file.items).sort()).toEqual(["offering:course", "site:blog"]);
    expect(file.items["offering:course"]!.uses["md-image.png"]).toEqual([{ kind: "lesson", lesson: "intro" }]);
    const index = offeringAssetIndex("course");
    expect(usesOf(index, selfAsset("md-image.png"))).toEqual(["lesson:intro"]);
    // Content changes after the build don't reach a deployment; nothing is parsed per request.
    put("content/offerings/course/module-1/more.mdx", "![u](../assets/unused.png)\n");
    expect(usesOf(offeringAssetIndex("course"), selfAsset("unused.png"))).toEqual([]);
  });

  it("builds an item on first use when the file is missing, unreadable, or lacks it, and keeps it", () => {
    for (const content of [null, "{not json", JSON.stringify({ version: 1, items: {}, failed: ["offering:course"] })]) {
      clearAssetIndexCache();
      if (content === null) fs.rmSync(path.join(project, ASSET_INDEX_FILE), { force: true });
      else put(ASSET_INDEX_FILE, content);
      const index = offeringAssetIndex("course");
      expect(usesOf(index, selfAsset("md-image.png"))).toEqual(["lesson:intro"]);
      // Kept for the instance: content is fixed for a deployment.
      expect(offeringAssetIndex("course")).toBe(index);
    }
  });

  it("throws (fail closed) only when that build fails too, and doesn't retry it per request", () => {
    put("content/offerings/course/resources.yaml", "resources: [broken]\n");
    expect(() => offeringAssetIndex("course")).toThrow();
    put("content/offerings/course/resources.yaml", "resources: {}\n");
    expect(() => offeringAssetIndex("course")).toThrow();
  });

  it("out of time (#353): the rest is left out, and the server builds it on first use with the same rules", () => {
    const list = (collection: string) => (collection === "offerings" ? ["course"] : ["blog"]);
    const { file, errors, late } = buildAllAssetIndexes(list, Date.now());
    expect([file.items, file.failed, errors, late]).toEqual([{}, [], [], ["offering:course", "site:blog"]]);
    put(ASSET_INDEX_FILE, JSON.stringify(file));
    const index = offeringAssetIndex("course");
    expect(usesOf(index, selfAsset("md-image.png"))).toEqual(["lesson:intro"]);
    expect(index).toEqual(buildOfferingAssetIndex("course"));
    expect(buildAllAssetIndexes(list, Date.now() + 60_000).late).toEqual([]);
  });

  it("lists items whose index can't be built as failed, leaving them out", () => {
    put("content/offerings/course/resources.yaml", "resources: [broken]\n");
    const file = writeIndexFile();
    expect(file.failed).toEqual(["offering:course"]);
    expect(file.items["offering:course"]).toBeUndefined();
  });
});

describe("strings built at run time in expressions: the page uses every file no page names", () => {
  beforeEach(() => {
    course("module-1/more.mdx", "![m](../assets/md-image.png)\n");
  });

  for (const [name, source] of [
    ["a + of strings", '<CourseImage src={"q3-" + "answers.png"} alt="" />'],
    ["a template with ${}", "export const n = 3\n\n<CourseImage src={`q${n}-answers.png`} alt=\"\" />"],
    [".concat / .join", '<CourseImage src={["q3", "answers.png"].join("-")} alt="" />'],
  ] as const) {
    it(name, () => {
      course("module-1/intro.mdx", `${source}\n`);
      const index = buildOfferingAssetIndex("course");
      expect(index.wildcard).toEqual([{ kind: "lesson", lesson: "intro" }]);
      for (const f of ["unused.png", "nested/deep.png"]) expect(usesOf(index, courseAsset(f)), f).toEqual(["lesson:intro"]);
      // A file a page names keeps exactly those uses: the wildcard never widens them.
      expect(usesOf(index, courseAsset("md-image.png"))).toEqual(["lesson:more"]);
      expect(serializeAssetIndex(index).wildcard).toEqual([{ kind: "lesson", lesson: "intro" }]);
      // Offering-wide files keep their exemption.
      expect(lookup(index, courseAsset("cover.png")).restricted).toBe(false);
      expect(lookup(index, courseAsset("glossary.png")).restricted).toBe(false);
    });
  }

  it("not for static expressions", () => {
    course("module-1/intro.mdx", '{1 + 2}\n\n<CourseImage src={"bare.png"} alt="" />\n');
    const index = buildOfferingAssetIndex("course");
    expect(usesOf(index, courseAsset("bare.png"))).toEqual(["lesson:intro"]);
    expect(usesOf(index, courseAsset("unused.png"))).toEqual([]);
    expect(index.wildcard).toEqual([]);
  });
});

describe("the runtime recheck follows symlinks", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    course("module-1/intro.mdx", "Hi\n");
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const later = () => vi.setSystemTime(new Date(Date.now() + RUNTIME_RECHECK_MS + 1));

  it("rebuilds when the real file behind a symlinked lesson changes", () => {
    put("repo/shared/more.mdx", "Hi\n");
    fs.symlinkSync(path.join(project, "repo/shared/more.mdx"), path.join(project, "repo/content/offerings/course/module-1/more.mdx"));
    expect(usesOf(offeringAssetIndex("course"), courseAsset("unused.png"))).toEqual([]);
    put("repo/shared/more.mdx", "Now ![u](../assets/unused.png), edited in place.\n");
    later();
    expect(usesOf(offeringAssetIndex("course"), courseAsset("unused.png"))).toEqual(["lesson:more"]);
  });

  it("rebuilds when a file inside a symlinked folder changes, and survives a link loop", () => {
    const real = path.join(project, "repo/content/offerings/course/module-1");
    fs.renameSync(real, path.join(project, "repo/module-src"));
    fs.symlinkSync(path.join(project, "repo/module-src"), real);
    fs.symlinkSync(path.join(project, "repo/module-src"), path.join(project, "repo/module-src/loop"));
    fs.symlinkSync(path.join(project, "repo/content/offerings/course"), path.join(project, "repo/content/offerings/course/assets/up"));
    put("repo/module-src/more.mdx", "Hi\n");
    expect(usesOf(offeringAssetIndex("course"), courseAsset("unused.png"))).toEqual([]);
    put("repo/module-src/more.mdx", "Now ![u](../assets/unused.png), edited in place.\n");
    later();
    expect(usesOf(offeringAssetIndex("course"), courseAsset("unused.png"))).toEqual(["lesson:more"]);
  });
});

describe("pages as their routes load them", () => {
  it("indexes a site page whose file is a symlink (the /s route renders it)", () => {
    site("pages/index.mdx", "Hi\n");
    site("elsewhere/real.mdx", "![p](../assets/page.png)\n");
    fs.symlinkSync(path.join(project, "repo/content/sites/blog/elsewhere/real.mdx"), path.join(project, "repo/content/sites/blog/pages/linked.mdx"));
    expect(usesOf(buildSiteAssetIndex("blog"), siteAsset("page.png"))).toEqual(["page:linked"]);
  });

  it("skips a lesson file its route can't read (it shows not found to everyone) instead of failing", () => {
    course("module-1/more.mdx", "![m](../assets/md-image.png)\n");
    fs.mkdirSync(path.join(project, "repo/content/offerings/course/module-1/intro.mdx"), { recursive: true });
    const index = buildOfferingAssetIndex("course");
    expect(usesOf(index, courseAsset("md-image.png"))).toEqual(["lesson:more"]);
  });
});
