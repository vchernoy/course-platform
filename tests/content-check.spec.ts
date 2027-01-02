import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkContent, formatProblem, needsRequest, withoutTitleHeading } from "../lib/content-check";

// <NotifyMe> awaits Clerk's auth(); the tests decide what it does (the real one needs a request).
const { auth } = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@clerk/nextjs/server", async (orig) => ({ ...(await orig<object>()), auth }));

/**
 * lib/content-check.ts on a temp project (config/sources.yaml with one folder source), like
 * tests/config-check.test.ts. Each broken file must be reported with its customer, item and file.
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

const OFFERING = `title: Course
format: course
modules:
  - slug: module-1
    title: One
    lessons:
      - slug: intro
        title: Intro
      - slug: calc
        title: Calculator
`;
const CALC = "````active-md\n```calc\ninput years = 10\nfv = 1000 * 1.05 ^ years\n```\n\nYears: :edit{input=years}\n\nValue: :value[fv]{format=fixed:2}\n````\n";
const SELFTEST = "```selftest\nquestions:\n  - question: Two plus two?\n    choices: [Three, Four]\n    answer: Four\n```\n";

async function lines() {
  const report = await checkContent();
  return { report, lines: report.problems.map((p) => `${p.level} ${formatProblem(p)}`) };
}

beforeEach(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "content-check-")));
  cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
  put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: repo\n");
  course("offering.yaml", OFFERING);
  course("module-1/intro.mdx", "# Intro\n\nHello <Callout type=\"tip\">Note</Callout>\n");
  course("module-1/calc.mdx", `Some text.\n\n${CALC}\n${SELFTEST}`);
  course("assets/savings.md", "```calc\ninput x = 2\ny = x * 3\n```\n\n:value[y]\n");
  site("site.yaml", "title: Blog\nvisibility: public\nnavigation:\n  - title: Home\n    page: index\n");
  site("pages/index.mdx", `Welcome.\n\n${CALC}`);
});

afterEach(() => {
  cwd.mockRestore();
  fs.rmSync(project, { recursive: true, force: true });
});

describe("content check (lib/content-check.ts)", () => {
  it("good content passes, and everything is counted", async () => {
    const { report, lines: found } = await lines();
    expect(found).toEqual([]);
    expect(report.counts).toMatchObject({ customers: 1, offerings: 1, lessons: 2, sites: 1, pages: 1, calculators: 2, selfTests: 1, errors: 0, warnings: 0 });
  });

  it("an article's dates and links in site.yaml (#47)", async () => {
    site("pages/articles.mdx", "# Articles\n");
    site("pages/fees.mdx", "# Fees\n\nText.\n");
    const yaml = (settings: string, articles = "[fees]") => site("site.yaml",
      `title: Blog\nvisibility: public\nnavigation:\n  - { title: Articles, page: articles }\narticleNavigation: { index: articles, pages: ${articles} }\npages:\n  fees: { ${settings} }\n`);
    yaml("date: 2026-05-01, updated: 2026-05-02, canonical: https://example.com/fees, originals: [https://example.com/fees]");
    expect((await lines()).lines).toEqual([]);
    yaml("date: 2026-02-30");
    expect((await lines()).lines).toEqual(['error acme/blog/site.yaml: pages.fees.date must be a real date written as YYYY-MM-DD, such as 2026-05-01 (got "2026-02-30")']);
    yaml("canonical: http://example.com/fees");
    expect((await lines()).lines).toEqual(["error acme/blog/site.yaml: pages.fees.canonical must be a full https:// address, such as https://example.com/article"]);
    // A date nobody would see is probably a forgotten list entry.
    yaml("date: 2026-05-01", "[]");
    expect((await lines()).lines).toEqual([expect.stringMatching(/^warning acme\/blog\/site\.yaml: pages\.fees\.date: fees is not listed in articleNavigation\.pages/)]);
  });

  it("broken MDX in a lesson", async () => {
    course("module-1/intro.mdx", "# Intro\n\nText\n\n<Callout type=\"tip\">\nnever closed\n");
    const { lines: found } = await lines();
    expect(found).toHaveLength(1);
    // The page drops the leading "# Intro"; the line number still matches the file.
    expect(found[0]).toMatch(/^error acme\/course\/module-1\/intro\.mdx: MDX does not compile: .*closing tag for `<Callout>` \(5:1/);
  });

  it("a broken active-md calculator, with its line in the lesson file", async () => {
    course("module-1/calc.mdx", `Some text.\n\n${CALC.replace("1000 * 1.05", "1000 * rate")}`);
    const { lines: found } = await lines();
    expect(found[0]).toBe('error acme/course/module-1/calc.mdx: active-md block at line 3: unknown name "rate" (page line 6)');
  });

  it("a bad offering.yaml field", async () => {
    course("offering.yaml", OFFERING.replace("format: course", "format: seminar"));
    const { lines: found } = await lines();
    expect(found).toEqual(['error acme/course/offering.yaml: "format" must be one of: course | webinar | workshop | mini-course']);
  });

  it("an offering.yaml that isn't YAML: what is wrong and where, and no line of the file", async () => {
    course("offering.yaml", `${OFFERING}    live: { at: 2027-06-02T09:00:00Z, zoom: { url: https://zoom.us/j/1, passcode: "s3cret } }\n`);
    const { lines: found } = await lines();
    expect(found).toEqual([expect.stringMatching(/^error acme\/course\/offering\.yaml: Missing closing "quote at line \d+, column \d+:$/)]);
  });

  it("a sales page that is gone (#353): an error in an open course, a warning in a draft", async () => {
    course("offering.yaml", `${OFFERING}salesPage: { site: blog }\n`);
    expect((await lines()).lines).toEqual([]);
    course("offering.yaml", `${OFFERING}salesPage: { site: blog, page: buy }\n`);
    expect((await lines()).lines).toEqual(["error acme/course/offering.yaml: salesPage: site blog has no page buy"]);
    course("offering.yaml", `${OFFERING}salesPage: { site: nosuch }\ndraft: true\n`);
    expect((await lines()).lines).toEqual(["warning acme/course/offering.yaml [draft]: salesPage: site nosuch not found"]);
  });

  it("a broken self-test, a missing <ActiveDocument> file and an unknown component", async () => {
    course("module-1/calc.mdx", `${SELFTEST.replace("answer: Four", "answer: Five")}\n<ActiveDocument source="../assets/missing.md" />\n`);
    course("module-1/intro.mdx", "Hello <NoSuchThing />\n");
    const { lines: found } = await lines();
    expect(found).toEqual([
      expect.stringMatching(/^error acme\/course\/module-1\/intro\.mdx: page fails to render: .*NoSuchThing/),
      expect.stringMatching(/^error acme\/course\/module-1\/calc\.mdx: selftest block at line 1: /),
      expect.stringMatching(/^error acme\/course\/module-1\/calc\.mdx: <ActiveDocument source="\.\.\/assets\/missing\.md"> at line 8: could not load the file/),
    ]);
  });

  it("a mistyped directive is a warning with its line; text with colons is not (#445)", async () => {
    course("module-1/intro.mdx", "Words[beg:end:step], key:value, x[a:b[0]], x[:n[0]], *x*:foo[1], \"key\":foo[1], 60:40.\n\n:ru[слово] and :rru[слово]\n\n:::warnning[Tax]\nText.\n:::\n\n:::tip\nFine.\n:::\n");
    const { lines: found } = await lines();
    expect(found.filter((l) => l.includes("unknown directive"))).toEqual([
      expect.stringMatching(/^warning .*intro\.mdx.*unknown directive :rru at line 3: readers see it as written/),
      expect.stringMatching(/^warning .*intro\.mdx.*unknown directive :::warnning at line 5: pages have no such block, so readers see at most its text/),
    ]);
    expect(found).toHaveLength(2);
  });

  it("an <ActiveDocument> file with a broken calculator", async () => {
    course("module-1/calc.mdx", '<ActiveDocument source="../assets/savings.md" />\n');
    course("assets/savings.md", "```calc\ny = nothing * 3\n```\n");
    const { lines: found } = await lines();
    expect(found).toEqual(['error acme/course/module-1/calc.mdx: <ActiveDocument source="../assets/savings.md"> at line 1: unknown name "nothing" (file line 2)']);
  });

  it("components' own error boxes: unknown video, unknown resource, missing glossary term", async () => {
    course("videos.yaml", "videos:\n  intro:\n    provider: youtube\n    videoId: dQw4w9WgXcQ\n");
    course("module-1/intro.mdx", '<VideoPlayer assetId="intro" />\n\n<VideoPlayer assetId="nope" />\n\n<ResourceLink assetId="missing-sheet" />\n');
    course("module-1/calc.mdx", "We cover <Term>ETF</Term> later.\n");
    const { report, lines: found } = await lines();
    expect(found).toEqual([
      "error acme/course/module-1/intro.mdx: VideoPlayer shows an error box: Unknown video nope. Add videos.nope in content/offerings/<slug>/videos.yaml.",
      "error acme/course/module-1/intro.mdx: ResourceLink shows an error box: Unknown resource missing-sheet. Add resources.missing-sheet in content/offerings/<slug>/resources.yaml.",
      "warning acme/course/module-1/calc.mdx: <Term>ETF</Term> is not in glossary.yaml (shown as plain text)",
    ]);
    expect(report.counts.errors).toBe(2);
  });

  it("an invalid <Quiz> (its role=note fallback box)", async () => {
    course("module-1/intro.mdx", '<Quiz question="Two plus two?" choices="not json" answer="0" />\n');
    const { lines: found } = await lines();
    expect(found).toEqual([expect.stringMatching(/^error acme\/course\/module-1\/intro\.mdx: Quiz shows an error box: Quiz could not load: use a JSON array string for choices/)]);
    // A valid quiz passes.
    course("module-1/intro.mdx", '<Quiz question="Two plus two?" choices=\'["Three","Four"]\' answer="1" />\n');
    expect((await lines()).lines).toEqual([]);
  });

  it("a video player with a bad YouTube id (MDX props)", async () => {
    course("module-1/intro.mdx", '<VideoPlayer provider="youtube" videoId="short" />\n');
    const { lines: found } = await lines();
    expect(found).toEqual(["error acme/course/module-1/intro.mdx: VideoPlayer shows an error box: YouTube video needs the 11-character videoId."]);
  });

  it("drafts are checked and labelled; their mistakes are warnings (work in progress)", async () => {
    course("offering.yaml", OFFERING.replace("      - slug: calc\n", "      - slug: calc\n        draft: true\n"));
    course("module-1/calc.mdx", "<Callout>\n");
    site("site.yaml", "title: Blog\nvisibility: public\nnavigation:\n  - title: Home\n    page: index\npages:\n  soon:\n    opensAt: 2999-01-01\n");
    site("pages/soon.mdx", "Oops {\n");
    const { report, lines: found } = await lines();
    expect(found).toEqual([
      expect.stringMatching(/^warning acme\/course\/module-1\/calc\.mdx \[draft\]: MDX does not compile/),
      expect.stringMatching(/^warning acme\/blog\/pages\/soon\.mdx \[scheduled\]: MDX does not compile/),
    ]);
    expect(report.counts).toMatchObject({ unreleased: 2, errors: 0, warnings: 2 });
  });

  it("a lesson listed but missing is an error; a lesson file nobody lists is a warning", async () => {
    fs.renameSync(path.join(project, "repo/content/offerings/course/module-1/calc.mdx"), path.join(project, "repo/content/offerings/course/module-1/calculator.mdx"));
    const { lines: found } = await lines();
    expect(found).toEqual([
      "error acme/course/module-1/calc.mdx: file is missing (offering.yaml modules[0].lessons[1] lists it)",
      "warning acme/course/module-1/calculator.mdx: not listed under module module-1 in offering.yaml, so nobody can open it",
    ]);
  });

  it("broken videos.yaml takes every lesson down", async () => {
    course("videos.yaml", "intro: { provider: nope }\n");
    const { lines: found } = await lines();
    expect(found).toEqual([expect.stringMatching(/^error acme\/course\/videos\.yaml: .*every lesson of this offering shows "not found"/)]);
  });

  it("site pages: broken MDX, a broken calculator and a bad site.yaml", async () => {
    site("pages/about.mdx", "Oops {\n");
    site("pages/index.mdx", `Welcome.\n\n${CALC.replace("1.05", "growth")}`);
    let { lines: found } = await lines();
    expect(found).toEqual([
      expect.stringMatching(/^error acme\/blog\/pages\/index\.mdx: active-md block at line 3: unknown name "growth" \(page line 6\)/),
      expect.stringMatching(/^error acme\/blog\/pages\/index\.mdx: active-md block at line 3: unknown name "growth" \(page line 11\)/),
      expect.stringMatching(/^error acme\/blog\/pages\/about\.mdx: MDX does not compile/),
    ]);
    site("site.yaml", "title: Blog\nvisibility: everyone\nnavigation: []\n");
    ({ lines: found } = await lines());
    expect(found).toEqual([expect.stringMatching(/^error acme\/blog\/site\.yaml: /)]);
  });

  it("a site mounted in one whose site.yaml is broken: both are named, and its pages are still checked", async () => {
    const ru = (rel: string, body: string) => put(`repo/content/sites/ru/${rel}`, body);
    ru("site.yaml", "title: Ru\nvisibility: public\nnavigation: []\nmount: blog/ru\n");
    ru("pages/index.mdx", "Oops {\n");
    site("site.yaml", "title: Blog\nvisibility: everyone\nnavigation: []\n");
    expect((await lines()).lines).toEqual([
      expect.stringMatching(/^error acme\/blog\/site\.yaml: /),
      expect.stringMatching(/^error acme\/ru\/site\.yaml: mount: not published at \/s\/blog\/ru, because site "blog" can't be loaded: site\.yaml: "visibility"/),
      expect.stringMatching(/^error acme\/ru\/pages\/index\.mdx: /),
    ]);
  });

  it("redirects and a mount that a build would leave out are errors, each named, and the pages are still checked", async () => {
    const ru = (rel: string, body: string) => put(`repo/content/sites/ru/${rel}`, body);
    ru("site.yaml", "title: Ru\nvisibility: public\nlanguage: ru\nnavigation: []\nmount: blog/ru\nmountTranslations: [fees]\nredirects: {old: blog/fees, older: blog/none}\n");
    ru("pages/index.mdx", "Hello.\n");
    ru("pages/fees.mdx", "Oops {\n");
    site("pages/fees.mdx", "Fees.\n");
    const blog = (settings: string) => site("site.yaml", `title: Blog\nvisibility: public\nnavigation: []\n${settings}`);
    blog("");
    expect((await lines()).lines).toEqual([
      expect.stringMatching(/^error acme\/ru\/site\.yaml: redirects: older doesn't redirect to blog\/none, because /),
      expect.stringMatching(/^error acme\/ru\/pages\/fees\.mdx: /),
    ]);
    blog("pages: {fees: {draft: true}}\n");
    expect((await lines()).lines).toEqual([
      expect.stringMatching(/^error acme\/ru\/site\.yaml: redirects: old doesn't redirect to blog\/fees, because /),
      expect.stringMatching(/^error acme\/ru\/site\.yaml: redirects: older /),
      expect.stringMatching(/^error acme\/ru\/site\.yaml: mountTranslations: page "fees" isn't paired with \/s\/blog\/fees/),
      expect.stringMatching(/^error acme\/ru\/pages\/fees\.mdx: /),
    ]);
    blog("draft: true\n");
    expect((await lines()).lines).toContainEqual(expect.stringMatching(/^error acme\/ru\/site\.yaml: mount: not published at \/s\/blog\/ru, because the home page of site "blog"/));
    // The team alone opens a draft or scheduled site: there it's work in progress.
    for (const [settings, label] of [["draft: true", "draft"], ["opensAt: 2999-01-01T00:00-07:00", "scheduled"]]) {
      ru("site.yaml", `title: Ru\nvisibility: public\nnavigation: []\nmount: blog/ru\nredirects: {older: blog/none}\n${settings}\n`);
      expect((await lines()).lines.slice(0, 2)).toEqual([
        expect.stringMatching(new RegExp(`^warning acme/ru/site\\.yaml \\[${label}\\]: redirects: older `)),
        expect.stringMatching(new RegExp(`^warning acme/ru/site\\.yaml \\[${label}\\]: mount: not published at `)),
      ]);
    }
  });

  it("two sites that claim one section: an error on both", async () => {
    for (const s of ["alt", "ru"]) {
      put(`repo/content/sites/${s}/site.yaml`, "title: Ru\nvisibility: public\nnavigation: []\nmount: blog/ru\n");
      put(`repo/content/sites/${s}/pages/index.mdx`, "Hello.\n");
    }
    expect((await lines()).lines).toEqual([
      expect.stringMatching(/^error acme\/alt\/site\.yaml: mount: published at \/s\/blog\/ru, but site "ru" asks for the same section/),
      expect.stringMatching(/^error acme\/ru\/site\.yaml: mount: not published at \/s\/blog\/ru, because site "alt" is already published there/),
    ]);
  });

  describe("async server components (<NotifyMe> on site pages)", () => {
    beforeEach(() => {
      vi.stubEnv("KIT_API_KEY_ACME", "test-key"); // NotifyMe renders (and calls auth()) only with a Kit key
      site("pages/index.mdx", "Welcome.\n\n<NotifyMe />\n");
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      auth.mockReset();
    });

    it("an async component that resolves renders like on the server: no problem", async () => {
      auth.mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 5));
        return { userId: null };
      });
      const { report, lines: found } = await lines();
      expect(found).toEqual([]);
      expect(auth).toHaveBeenCalled();
      expect(report.counts.pages).toBe(1);
    });

    it("an async component that throws is an error", async () => {
      auth.mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 5));
        throw new Error("notify-me exploded");
      });
      const { lines: found } = await lines();
      expect(found).toEqual(["error acme/blog/pages/index.mdx: page fails to render: notify-me exploded"]);
    });

    it("a component that needs the live request is a warning, not an error", async () => {
      auth.mockImplementation(async () => {
        throw new Error("Clerk: auth() was called but Clerk can't detect usage of clerkMiddleware().");
      });
      const { report, lines: found } = await lines();
      expect(found).toEqual([expect.stringMatching(/^warning acme\/blog\/pages\/index\.mdx: part of the page needs a live request/)]);
      expect(report.counts.errors).toBe(0);
    });
  });

  it("works without the users source, and names sources that are not on disk", async () => {
    put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: repo\n      - repo: acme/private-users\n        id: users\n        tokenEnv: GITHUB_TOKEN_ACME\n");
    const { report, lines: found } = await lines();
    expect(found).toEqual([]);
    expect(report.missingSources).toEqual(["acme/users"]);
    expect(report.missingDirSources).toEqual([]);
    expect(report.counts.lessons).toBe(2);
  });

  it("names folder sources that are not on disk (a wrong path)", async () => {
    put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: repo\n        path: wrong\n");
    const { report } = await lines();
    expect(report.missingDirSources).toEqual(["acme/repo"]);
    expect(report.counts.offerings + report.counts.sites).toBe(0);
  });

  it("no email addresses in messages", async () => {
    site("site.yaml", "title: Blog\nvisibility: private\nsharedWith: [jane.doe@example.com, 42]\nnavigation: []\n");
    const { lines: found } = await lines();
    expect(found).toHaveLength(1);
    expect(found.join("\n")).not.toMatch(/jane\.doe@/);
  });

  it("tells request-only errors (Clerk, next/headers) from real ones", () => {
    expect(needsRequest(new Error("`headers` was called outside a request scope."))).toBe(true);
    // Clerk's server entry outside Next.js's server runtime (no Kit key needed to hit it offline).
    expect(needsRequest(new Error("This module cannot be imported from a Client Component module. It should only be used from a Server Component."))).toBe(true);
    expect(needsRequest(new Error("Expected component `Foo` to be defined"))).toBe(false);
  });

  it("keeps line numbers when the title heading is dropped", () => {
    expect(withoutTitleHeading("# Intro\n\nText", "Intro")).toBe("\n\nText");
    expect(withoutTitleHeading("Text", "Intro")).toBe("Text");
  });
});

describe("public calculator datasets in content checks", () => {
  const markdown = "```calc\ninput n = 2\nresult = market.price[0] * n\n```\n\n:value[result]\n";
  const inline = '````active-md data="market"\n' + markdown + "````\n";
  const file = '<ActiveDocument source="../assets/price.md" data="market" />\n';

  beforeEach(() => {
    site("public-data/market.json", '{"price":[17]}');
    site("assets/price.md", markdown);
    site("pages/index.mdx", `${inline}\n${file}`);
  });

  it("resolves both fences and files, and rechecks a data-only update", async () => {
    const { report, lines: found } = await lines();
    expect(found).toEqual([]);
    expect(report.counts.calculators).toBe(3); // two site calculators and the original lesson
    site("public-data/market.json", '{"other":[17]}');
    const { lines: broken } = await lines();
    expect(broken).toEqual([
      expect.stringMatching(/^error acme\/blog\/pages\/index.mdx: active-md block at line 1 .*market.*price.*\(page line 4\)/),
      expect.stringMatching(/^error acme\/blog\/pages\/index.mdx: <ActiveDocument .*market.*price.*\(file line 3\)/),
    ]);
  });

  it("reports dataset failures even if the calculator works without data", async () => {
    site("pages/index.mdx", CALC.replace("active-md", 'active-md data="missing"'));
    const { lines: found } = await lines();
    expect(found).toEqual([expect.stringMatching(/^error acme\/blog\/pages\/index.mdx: active-md block at line 1 .*dataset missing/)]);
  });

  it("rejects malformed metadata and boolean attributes", async () => {
    site("pages/index.mdx", inline.replace('data="market"', 'data=market') + "\n" + file.replace('data="market"', "data"));
    const { lines: found } = await lines();
    expect(found.filter((msg) => msg.includes('expected a single data="name"'))).toHaveLength(2);
  });

  it("rejects direct use of the internal inline component to load data", async () => {
    site("pages/index.mdx", '<ActiveDocumentInline data="market" content="Static text" />');
    const { lines: found } = await lines();
    expect(found).toEqual([expect.stringContaining("ActiveDocumentInline at line 1: use a fenced active-md block")]);
  });

  it("never loads a site's data for offering lessons", async () => {
    course("assets/price.md", markdown);
    course("module-1/calc.mdx", `${inline}\n${file}`);
    const { lines: found } = await lines();
    expect(found).toEqual([
      expect.stringMatching(/^error acme\/course\/module-1\/calc.mdx: active-md block .*only available on site pages/),
      expect.stringMatching(/^error acme\/course\/module-1\/calc.mdx: <ActiveDocument .*only available on site pages/),
    ]);
  });
});

describe("shared Calc libraries in content checks", () => {
  const dir = "repo/content/public-modules/quotes/";
  const doc = "```calc\nresult = pricing.cost(3)\n```\n\n:value[result]";
  const fence = '````active-md shared="quotes"\n' + doc + '\n````\n';
  const file = '<ActiveDocument source="../assets/price.md" shared="quotes" />\n';

  it("validates lesson bundles against current grants and exports, including file documents", async () => {
    put(dir + "manifest.json", '{"sites":[],"offerings":["course"],"modules":[{"kind":"calc","name":"pricing"}]}');
    put(dir + "pricing.calc", "fn cost(q) q * 17\nexport {cost}");
    course("assets/price.md", doc);
    course("module-1/calc.mdx", fence + "\n" + file);
    expect((await lines()).lines).toEqual([]);
    put(dir + "pricing.calc", "fn changed(q) q * 17\nexport {changed}");
    const broken = (await lines()).lines;
    expect(broken).toHaveLength(2);
    expect(broken.every((msg) => msg.includes("shared quotes") && msg.includes("cost"))).toBe(true);
  });

  it("checks files and fences against current library exports and rejects mixed selectors and unlisted lessons", async () => {
    put(dir + "manifest.json", '{"sites":["blog"],"modules":[{"kind":"calc","name":"pricing"}]}');
    put(dir + "pricing.calc", "fn cost(q) q * 17\nexport {cost}");
    site("assets/price.md", doc);
    site("pages/index.mdx", fence + "\n" + file);
    expect((await lines()).lines).toEqual([]);
    put(dir + "pricing.calc", "fn changed(q) q * 17\nexport {changed}");
    const broken = (await lines()).lines;
    expect(broken).toHaveLength(2);
    expect(broken.every((msg) => msg.includes("shared quotes") && msg.includes("cost"))).toBe(true);
    site("pages/index.mdx", fence.replace("shared=", 'data="quotes" shared=') + "\n" + file.replace("shared=", 'data="quotes" shared='));
    course("assets/price.md", doc);
    course("module-1/calc.mdx", fence + "\n" + file);
    const invalid = (await lines()).lines;
    expect(invalid.filter((msg) => msg.includes("for this offering"))).toHaveLength(2);
    expect(invalid.filter((msg) => msg.includes("expected a single"))).toHaveLength(2);
  });
});

describe("authored scenario IDs", () => {
  it("permits unique IDs and rejects duplicate or malformed declarations", async () => {
    const block = (id: string) => '````active-md scenario="' + id + '"\n```calc\ninput x = 1\n```\n:value[x]\n````\n';
    site("pages/index.mdx", block("a") + block("b"));
    expect((await lines()).lines).toEqual([]);
    site("pages/index.mdx", block("a") + block("a"));
    expect((await lines()).lines.join(" ")).toContain("scenario must be unique");
    site("pages/index.mdx", block("bad/id"));
    expect((await lines()).lines.join(" ")).toContain("expected a single");
  });

  const file = (attributes: string) => `<ActiveDocument source="../assets/savings.md" ${attributes} />\n`;
  const fence = CALC.replace("active-md", 'active-md scenario="growth"');

  it("works the same in lessons and on <ActiveDocument>", async () => {
    site("assets/savings.md", "```calc\ninput x = 2\n```\n\n:value[x]\n");
    for (const [put, page, name] of [[course, "module-1/calc.mdx", "course/module-1/calc.mdx"], [site, "pages/index.mdx", "blog/pages/index.mdx"]] as const) {
      put(page, fence + file('scenario="savings"'));
      expect((await lines()).lines).toEqual([]);
      put(page, `${fence}\n${file('scenario="growth"')}`);
      expect((await lines()).lines).toEqual([
        `error acme/${name}: <ActiveDocument source="../assets/savings.md"> at line 12: scenario must be unique on a page; "growth" is already used at line 1; give the newer calculator another name`,
      ]);
      for (const wrong of ['scenario="Growth"', "scenario", "scenario={'growth'}", 'scenario="a" scenario="b"']) {
        put(page, file(wrong));
        expect((await lines()).lines).toEqual([expect.stringMatching(/ at line 1: expected a single .*scenario="name"/)]);
      }
      put(page, "Text\n");
    }
  });

  it("the live-session note shares its IDs with the module's first page, not with the others", async () => {
    course("module-1/live.mdx", fence);
    course("module-1/calc.mdx", fence);
    expect((await lines()).lines).toEqual([]);
    course("module-1/intro.mdx", `Hello\n\n${fence}`);
    expect((await lines()).lines).toEqual([
      'error acme/course/module-1/live.mdx: calculator at line 1: scenario must be unique on a page; "growth" is already used at line 3 of module-1/intro.mdx, the page that shows this note; give the newer calculator another name',
    ]);
  });
});

describe("the live note while the module's first pages aren't open", () => {
  const fence = CALC.replace("active-md", 'active-md scenario="growth"');
  const says = (level: string, page: string, label = "") =>
    `${level} acme/course/module-1/live.mdx${label}: calculator at line 1: scenario must be unique on a page; "growth" is already used at line 1 of module-1/${page}.mdx, the page that shows this note; give the newer calculator another name`;

  it("students have it on the first open page, the team on the first one", async () => {
    course("module-1/live.mdx", fence);
    for (const [closed, label] of [["draft: true", "draft"], ['opensAt: "2099-01-01T00:00:00Z"', "scheduled"]]) {
      course("offering.yaml", OFFERING.replace("title: Intro\n", `title: Intro\n        ${closed}\n`));
      course("module-1/intro.mdx", "Hello\n");
      course("module-1/calc.mdx", fence);
      expect((await lines()).lines).toEqual([says("error", "calc")]);
      // On a page that isn't open yet, a mistake is a warning, as everywhere.
      course("module-1/intro.mdx", fence);
      course("module-1/calc.mdx", "Hello\n");
      expect((await lines()).lines).toEqual([says("warning", "intro", ` [${label}]`)]);
    }
    // In a draft module the first page is still the first one.
    course("offering.yaml", OFFERING.replace("title: One\n", "title: One\n    draft: true\n"));
    course("module-1/intro.mdx", "Hello\n");
    course("module-1/calc.mdx", fence);
    expect((await lines()).lines).toEqual([]);
  });
});

describe("ActiveMD quiz directives (pages show them as source text)", () => {
  const QUIZ = ":::question{type=single}\nTwo plus two?\n\n::choice[Three]\n::choice[Four]{correct}\n:::\n\n::quiz-submit[Check]\n";

  it("in an active-md block of a lesson: an error with the page line and the self-test to use", async () => {
    course("module-1/calc.mdx", `Some text.\n\n\`\`\`\`active-md\nTry it.\n\n${QUIZ}\`\`\`\`\n`);
    expect((await lines()).lines).toEqual([
      "error acme/course/module-1/calc.mdx: active-md block at line 3: ActiveMD quizzes (:::question, ::choice, ::quiz-submit) don't work here, readers see their source text; use a ```selftest block instead (page line 6)",
    ]);
  });

  it("in an <ActiveDocument> file: the line of that file; a number question's :answer too", async () => {
    course("module-1/calc.mdx", '<ActiveDocument source="../assets/savings.md" />\n');
    course("assets/savings.md", "Text\n\n:::question{type=number}\nTwo plus two?\n:answer[4]\n:::\n\n::quiz-submit\n");
    expect((await lines()).lines).toEqual([
      expect.stringMatching(/^error acme\/course\/module-1\/calc\.mdx: <ActiveDocument .* at line 1: ActiveMD quizzes \(:::question, :answer, ::quiz-submit\) .*selftest.* \(file line 3\)$/),
    ]);
  });

  it("a misplaced directive: said once, and that readers see an error", async () => {
    course("module-1/calc.mdx", "````active-md\nTwo plus two?\n\n:answer[4]\n````\n");
    expect((await lines()).lines).toEqual([
      "error acme/course/module-1/calc.mdx: active-md block at line 1: ActiveMD quizzes (:answer) don't work here, readers see an error instead of the calculator; use a ```selftest block instead (page line 4)",
    ]);
    // The calculator's other mistakes are still listed.
    course("module-1/calc.mdx", "````active-md\n```calc\ny = rate * 2\n```\n\n:answer[4]\n````\n");
    const both = (await lines()).lines;
    expect(both).toHaveLength(2);
    expect(both.join("\n")).toMatch(/ActiveMD quizzes \(:answer\)[^]*unknown name "rate"/);
  });

  it("on a site page, which has no self-tests", async () => {
    site("pages/index.mdx", `\`\`\`\`active-md\n${QUIZ}\`\`\`\`\n`);
    expect((await lines()).lines).toEqual([expect.stringMatching(/^error acme\/blog\/pages\/index\.mdx: active-md block at line 1: .*move it to a lesson.* \(page line 2\)$/)]);
  });

  it("examples and plain words are not quizzes", async () => {
    const shown = `Write \`:::question\` or \\:answer like this:\n\n\`\`\`text\n${QUIZ}\`\`\`\n\nQuestion: which answer? A choice: three.\n`;
    course("module-1/calc.mdx", `\`\`\`\`active-md\n${shown}\`\`\`\`\n\n\`\`\`\`md\n${QUIZ}\`\`\`\`\n\n${SELFTEST}`);
    expect((await lines()).lines).toEqual([]);
  });

  it("in a draft lesson: a warning, like its other mistakes", async () => {
    course("offering.yaml", OFFERING.replace("      - slug: calc\n", "      - slug: calc\n        draft: true\n"));
    course("module-1/calc.mdx", `\`\`\`\`active-md\n${QUIZ}\`\`\`\`\n`);
    expect((await lines()).lines).toEqual([expect.stringMatching(/^warning acme\/course\/module-1\/calc\.mdx \[draft\]: .*ActiveMD quizzes/)]);
  });
});
