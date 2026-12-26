import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fromHtml } from "hast-util-from-html";
import { visit } from "unist-util-visit";
import { prerender } from "react-dom/static";
import SiteIndex, { generateMetadata } from "../app/s-anon/[siteSlug]/page";
import { renderToStaticMarkup } from "react-dom/server";
import { compileSitePageMdx } from "../lib/mdx-site-compile";
import { checkContent } from "../lib/content-check";
import { salesPageProblem, checkCustomerConfig } from "../lib/config-check";
import { loadOffering } from "../lib/offerings";
import { referralLinkHref, salesPageClickCounts } from "../lib/referral-sales-page";
import { loadSitePageForViewer } from "../lib/site-page-load";
import { loadSite, listSiteSlugs, loadSitePageSource } from "../lib/sites";
import { emailHasOfferingAccess } from "../lib/students";
import { loadArticleIndexTaxonomy } from "../lib/site-article-taxonomy";
import { loadPublicSiteTopics, loadSiteTaxonomy } from "../lib/site-taxonomy";
import { TOPIC_LIMITS } from "../lib/topic-taxonomy";

const NOW = Date.parse("2027-01-01T00:00:00Z");
let project: string;
let restore: () => void;
const blog = "a/content/sites/blog";
const magazine = "a/content/sites/magazine";
const other = "b/content/sites/other";
const pages = ["post", "plain", "russian", "drafted", "private-post", "unlisted", "members", "future", "outside"];
const candidates = [...pages, "missing", "moved", "foreign", "legacy-post", "post", "not-an-article", "../other"];

const concept = (id: string, parents: string[] = [], related: string[] = []) => ({
  id, slug: id, labels: {
    en: { preferred: "English " + id, hidden: ["Hidden alias " + id] },
    ru: { preferred: "Russian " + id },
  }, parents, related,
});
const taxonomy = {
  version: 1, concepts: [
    concept("root"), concept("topic", ["root"], ["secret-related"]),
    concept("secret-related"), concept("secret-draft"), concept("secret-private"), concept("secret-unlisted"),
    concept("secret-members"), concept("secret-future"), concept("secret-outside"), concept("russian-only"),
  ], retired: [{ id: "secret-retired", slug: "secret-dead-slug", redirectTo: "topic", aliases: { en: ["secret-dead-alias"] } }],
};
type Settings = Record<string, unknown>;
function put(file: string, body: string | Buffer) {
  const dst = path.join(project, file);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, body);
}
function settings(extra: Record<string, Settings> = {}, tagged = true) {
  const optional: Record<string, Settings> = {
    "russian": { language: "ru" },
    "drafted": { draft: true },
    "private-post": { visibility: "private" },
    "unlisted": { visibility: "unlisted" },
    "members": { access: "members" },
    "future": { opensAt: "2027-02-01" },
    "outside": { canonical: "https://example.org/legacy-copy" },
  };
  if (tagged) for (const [page, id] of Object.entries({
    post: "topic", russian: "russian-only", drafted: "secret-draft",
    "private-post": "secret-private", unlisted: "secret-unlisted", members: "secret-members",
    future: "secret-future", outside: "secret-outside",
  })) optional[page] = { ...optional[page], topics: [id] };
  for (const [page, fields] of Object.entries(extra)) optional[page] = { ...optional[page], ...fields };
  return {
    title: "Blog", visibility: "public", navigation: [{ title: "Home", page: "index" }],
    articleNavigation: { index: "index", pages },
    redirects: { moved: "magazine/new-name", foreign: "other/other-post", "legacy-post": "blog/post" },
    pages: optional,
  };
}
function setSite(extra: Record<string, Settings> = {}, tagged = true) {
  put(`${blog}/site.yaml`, yaml.stringify(settings(extra, tagged)));
}
const rowSource = candidates.filter(x => x !== "../other").map(page => `<ArticleRow page="${page}" />`).join("\n\n");
const render = async () => renderToStaticMarkup(await compileSitePageMdx({ siteSlug: "blog", pageSlug: "index", source: rowSource, preview: true }));

beforeEach(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "site-topics-")));
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
  restore = () => cwd.mockRestore();
  put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: a\n  - id: other-customer\n    sources:\n      - dir: b\n");
  setSite({}, false);
  put(`${blog}/pages/index.mdx`, "# Ordinary index\n");
  put(`${blog}/pages/buy.mdx`, "# Same tenant sales page\n");
  put(`${blog}/pages/not-an-article.mdx`, "# Ordinary other page\n");
  for (const page of pages) put(`${blog}/pages/${page}.mdx`, `# Article ${page}\n\nThis description belongs to ${page}.\n`);
  put(`${magazine}/site.yaml`, "title: Magazine\nvisibility: public\nnavigation: []\n");
  put(`${magazine}/pages/index.mdx`, "# Magazine");
  put(`${magazine}/pages/new-name.mdx`, "# Moved elsewhere");
  put(`${other}/site.yaml`, "title: Other\nvisibility: public\nnavigation: [{ title: Home, page: index }]\narticleNavigation: { index: index, pages: [other-post] }\npages:\n  other-post: { topics: [other-topic] }\n");
  put(`${other}/pages/index.mdx`, "# Other customer");
  put(`${other}/pages/other-post.mdx`, "# Unrelated customer's article");
  put(`${other}/taxonomy.yaml`, yaml.stringify({ version: 1, concepts: [concept("other-topic")] }));
  put("a/content/offerings/course/offering.yaml", "title: Course\nformat: course\nvisibility: public\nsalesPage: { site: blog, page: buy }\nmodules:\n  - slug: m\n    title: M\n    lessons:\n      - slug: a\n        title: A\n");
  put("a/content/offerings/course/m/a.mdx", "# Lesson\n");
  put("a/config/students.yaml", "students:\n  - email: pupil@example.test\n    offerings: [course]\n");
});
afterEach(() => { restore(); fs.rmSync(project, { recursive: true, force: true }); });

describe("nonblocking site-local taxonomy integration", () => {
  it("keeps ordinary page metadata and server-rendered cards byte-identical with absent, valid and invalid topics", async () => {
    const baseline = await render();
    expect(loadSiteTaxonomy("blog").kind).toBe("absent");
    expect(loadPublicSiteTopics("blog", candidates, "en", NOW)).toBeNull();
    const before = loadSite("blog");
    // Actual same-site sales/referral/enrollment entry points, no network and only synthetic records.
    const business = () => ({
      sales: salesPageProblem("acme", "course"),
      checks: checkCustomerConfig("acme"),
      clicks: salesPageClickCounts("blog", "buy", "course", NOW),
      href: referralLinkHref("course", loadOffering("course"), "code", NOW),
      access: emailHasOfferingAccess("pupil@example.test", "course"),
    });
    expect(business()).toEqual({ sales: null, checks: [], clicks: true, href: "/s/blog/buy?ref=code&c=course", access: true });
    const previousBusiness = business();
    put(`${blog}/taxonomy.yaml`, yaml.stringify(taxonomy));
    setSite();
    expect(loadSite("blog")).toEqual(before);
    expect(loadSiteTaxonomy("blog").kind).toBe("ready");
    expect(await render()).toBe(baseline);
    expect(business()).toEqual(previousBusiness);

    // Syntactically valid site.yaml but nonsensical topic metadata, missing taxonomy, broken YAML,
    // incorrect page assignment, unrecognized retired ID and orphan pure-topic setting.
    const badCases: [string | undefined, Record<string, Settings>][] = [
      [undefined, {}],
      ["version: [broken", {}],
      [yaml.stringify(taxonomy), { post: { topics: { "secret-value": true } } }],
      [yaml.stringify(taxonomy), { post: { topics: ["secret-retired"] } }],
      [yaml.stringify(taxonomy), { "bogus-page": { topics: ["secret-value"] } }],
      [yaml.stringify(taxonomy), { "../invalid": { topics: ["secret-value"] } }],
    ];
    for (const [text, change] of badCases) {
      if (text === undefined) fs.rmSync(path.join(project, blog, "taxonomy.yaml"));
      else put(`${blog}/taxonomy.yaml`, text);
      setSite(change);
      const bad = loadSiteTaxonomy("blog");
      expect(bad.kind).toBe("invalid");
      expect(JSON.stringify(bad.diagnostics)).not.toContain("secret-value");
      expect(loadPublicSiteTopics("blog", candidates, "en", NOW)).toBeNull();
      expect(loadSite("blog")).toEqual(before);
      expect(listSiteSlugs()).toContain("blog");
      const viewed = await loadSitePageForViewer("blog", "buy", { isTeam: false });
      expect(viewed?.view.indexable).toBe(true);
      expect(loadSitePageSource("blog", "buy")).toBe("# Same tenant sales page\n");
      expect(await render()).toBe(baseline);
      expect(business()).toEqual(previousBusiness);
      expect(loadSiteTaxonomy("other").kind).toBe("ready");
    }
    setSite({ post: { visibility: "invalid" } });
    expect(() => loadSite("blog")).toThrow(/visibility/);
  });

  it("only projects same-site canonical public source-present declared rows, locale, authorized labels and counts", () => {
    put(`${blog}/taxonomy.yaml`, yaml.stringify(taxonomy));
    setSite();
    const en = loadPublicSiteTopics("blog", candidates, "en", NOW)!;
    expect(en.rows).toEqual([{ id: "post", topics: ["topic"] }, { id: "plain", topics: [] }]);
    expect(en.concepts).toEqual([
      { id: "root", slug: "root", label: "English root", parents: [], related: [], exactCount: 0, inclusiveCount: 1 },
      { id: "topic", slug: "topic", label: "English topic", parents: ["root"], related: [], exactCount: 1, inclusiveCount: 1 },
    ]);
    expect(JSON.stringify(en)).not.toMatch(/secret|retired|Hidden alias|russian|other-topic|moved|foreign|legacy-post|outside|missing|not-an-article/i);
    const problems: string[] = [];
    expect(loadPublicSiteTopics("blog", Array(TOPIC_LIMITS.rows + 1).fill("post"), "en", NOW, d => problems.push(d.message))).toBeNull();
    expect(problems).toEqual(["article candidate limit exceeded"]);
    const ru = loadPublicSiteTopics("blog", candidates, "ru", NOW)!;
    expect(ru.rows).toEqual([{ id: "russian", topics: ["russian-only"] }]);
    expect(ru.concepts[0]?.label).toBe("Russian russian-only");
    expect(JSON.stringify(ru)).not.toMatch(/English|secret|root/);

    // Visibility/time changes must take effect without stale cached metadata. A second customer
    // never shares postings, even when a candidate name resembles a local row.
    const otherPayload = loadPublicSiteTopics("other", ["other-post", "post"], "en", NOW)!;
    expect(JSON.stringify(otherPayload)).not.toMatch(/English topic|secret|root/);
    setSite({ post: { visibility: "private" } });
    expect(loadPublicSiteTopics("blog", candidates, "en", NOW)).toEqual({ locale: "en", rows: [{ id: "plain", topics: [] }], concepts: [] });
    expect(loadPublicSiteTopics("blog", candidates, "en", Date.parse("2027-03-01T00:00:00Z"))?.concepts.map(c => c.id)).toEqual(["secret-future"]);
    put(`${blog}/taxonomy.yaml`, "version: 2\nconcepts: []");
    expect(loadPublicSiteTopics("blog", candidates, "en", NOW)).toBeNull();
  });

  it("refuses taxonomy symlinks (including another tenant), oversize, non-regular files, invalid encoding and never falls back", () => {
    setSite();
    const file = path.join(project, blog, "taxonomy.yaml");
    put(`${blog}/taxonomy.yaml`, yaml.stringify(taxonomy));
    expect(loadSiteTaxonomy("blog").kind).toBe("ready");
    fs.unlinkSync(file);
    fs.symlinkSync(path.join(project, other, "taxonomy.yaml"), file);
    expect(loadSiteTaxonomy("blog").kind).toBe("invalid");
    expect(JSON.stringify(loadSiteTaxonomy("blog"))).not.toMatch(/other-topic|other-customer|site-topics-/);
    fs.unlinkSync(file);
    fs.symlinkSync(path.join(project, "absent-taxonomy"), file);
    expect(loadSiteTaxonomy("blog").kind).toBe("invalid");
    fs.unlinkSync(file);
    fs.mkdirSync(file);
    expect(loadSiteTaxonomy("blog").kind).toBe("invalid");
    fs.rmdirSync(file);
    put(`${blog}/taxonomy.yaml`, Buffer.alloc(TOPIC_LIMITS.bytes + 1, 0x20));
    expect(loadSiteTaxonomy("blog").kind).toBe("invalid");
    put(`${blog}/taxonomy.yaml`, Buffer.from([0xc3, 0x28]));
    expect(loadSiteTaxonomy("blog").kind).toBe("invalid");
    expect(loadPublicSiteTopics("blog", candidates, "en", NOW)).toBeNull();
    expect(loadSite("blog").title).toBe("Blog");
  });

  it("includes diagnostics in strict content checking without skipping ordinary pages or same-tenant offering", async () => {
    // Remove intentional cross-tenant redirect: it independently fails the existing address check.
    const meta = settings();
    delete (meta.redirects as Partial<typeof meta.redirects>).foreign;
    put(`${blog}/site.yaml`, yaml.stringify(meta));
    put(`${blog}/taxonomy.yaml`, yaml.stringify(taxonomy));
    const good = await checkContent({ customers: ["acme"], nowMs: NOW });
    expect(good.problems.filter(p => /taxonomy|topic assignment/i.test(p.message) || p.file === "taxonomy.yaml")).toEqual([]);
    put(`${blog}/taxonomy.yaml`, "version: 2\nconcepts: []");
    const bad = await checkContent({ customers: ["acme"], nowMs: NOW });
    expect(bad.problems).toContainEqual(expect.objectContaining({
      level: "error", customer: "acme", item: "blog", file: "taxonomy.yaml", message: "taxonomy.version: expected version 1",
    }));
    expect(bad.counts.pages).toBe(good.counts.pages);
    expect(bad.counts.offerings).toBe(1);
    expect(bad.counts.lessons).toBe(1);
    expect(loadSite("blog").title).toBe("Blog");
  });
});

describe("public opt-in article index integration (#422)", () => {
  const indexSource = "# Library\n\n<ArticleTopics />\n\n## First\n\n" + rowSource;
  const unusedConcept = concept("unused-visible");
  const writeIndex = (flag: unknown, language: "en" | "ru" = "en", source = indexSource) => {
    const meta = settings({ post: { language: "en" }, plain: { language: "en" } });
    put(`${blog}/site.yaml`, yaml.stringify({
      ...meta,
      language,
      articleNavigation: {
        ...meta.articleNavigation, taxonomy: flag, pages: [...meta.articleNavigation.pages, "unused-visible"],
      },
      pages: { ...meta.pages, "unused-visible": { topics: ["unused-visible"] } },
    }));
    put(`${blog}/pages/index.mdx`, source);
    put(`${blog}/pages/unused-visible.mdx`, "# Not a listed card");
    put(`${blog}/taxonomy.yaml`, yaml.stringify({ ...taxonomy, concepts: [...taxonomy.concepts, unusedConcept] }));
  };
  const route = async () => new Response((await prerender(await SiteIndex({ params: Promise.resolve({ siteSlug: "blog" }) }))).prelude).text();
  const projection = (source = indexSource) => loadArticleIndexTaxonomy("blog", loadSite("blog"), "index", source, NOW);

  it("only exposes the canonical enabled index's public same-locale payload; preserves old HTML when disabled/invalid", async () => {
    writeIndex(false);
    const baseline = await route();
    expect(baseline).not.toContain("data-site-taxonomy");
    expect(projection()).toBeUndefined();
    writeIndex(true);
    expect(projection()).toEqual({
      concepts: [
        { id: "root", label: "English root", parents: [], count: 1 },
        { id: "topic", label: "English topic", parents: ["root"], count: 1 },
      ],
      rows: [{ href: "/s/blog/post", topics: ["topic"] }],
    });
    const enabled = await route();
    expect(enabled).toContain('data-site-taxonomy=""');
    expect(enabled).toContain("English root");
    expect(enabled).toContain("All selected");
    expect(enabled).toContain("Search articles");
    expect(enabled).toContain("Article plain");
    expect(enabled).not.toMatch(/Hidden alias|English secret-|English unused-visible|English russian-only|other-topic/);
    expect(await generateMetadata({ params: Promise.resolve({ siteSlug: "blog" }) })).toMatchObject({ alternates: { canonical: "/s/blog" } });

    // Current file removal/invalid settings must not reuse previous public tags.
    put(`${blog}/taxonomy.yaml`, "invalid: true");
    expect(projection()).toBeUndefined();
    expect(await route()).toBe(baseline);
    writeIndex("yes");
    expect(loadSiteTaxonomy("blog").kind).toBe("invalid");
    expect(await route()).toBe(baseline);
  });

  it("uses the index language and never exposes concepts from absent cards or a hidden/external index", async () => {
    writeIndex(true, "ru", indexSource);
    const data = projection();
    expect(data).toEqual({
      concepts: [{ id: "russian-only", label: "Russian russian-only", parents: [], count: 1 }],
      rows: [{ href: "/s/blog/russian", topics: ["russian-only"] }],
    });
    const ruHtml = await route();
    expect(ruHtml).toContain("Темы статей");
    expect(ruHtml).toContain("Все выбранные");
    expect(ruHtml).not.toContain("English topic");
    writeIndex(true, "en", '# Library\n\n<ArticleRow page="unused-visible" />\n\n<ArticleTopics />\n\n## First\n\n<ArticleRow page="post" />');
    expect(projection(loadSitePageSource("blog","index"))?.concepts.map(c => c.id)).toEqual(["root", "topic"]);
    expect(loadArticleIndexTaxonomy("blog", loadSite("blog"), "post", indexSource, NOW)).toBeUndefined();
    const site = loadSite("blog");
    expect(loadArticleIndexTaxonomy("blog", { ...site, pages: { ...site.pages, index: { visibility: "unlisted" } } }, "index", indexSource, NOW)).toBeUndefined();
    expect(loadArticleIndexTaxonomy("blog", { ...site, pages: { ...site.pages, index: { canonical: "https://example.org/index" } } }, "index", indexSource, NOW)).toBeUndefined();
    expect(projection(indexSource + "\n\n<ArticleTopics />")).toBeUndefined();
    expect(projection(indexSource + '\n\n:::details[Hidden]\n<ArticleTopics />\n:::\n')).toBeUndefined();
    expect(projection(indexSource + '\n\n:::ru\n<ArticleRow page="unused-visible" />\n:::\n')?.concepts.map(c => c.id)).toEqual(["root", "topic"]);
    expect(projection('# Library\n\n<ArticleTopics />\n\n## First\n\n<ArticleRow page={"post"} />')).toBeUndefined();
  });

  it("fails closed for transparent fragment siblings instead of silently omitting a tagged card", async () => {
    const prefix = '# Library\n\n<ArticleTopics />\n\n## First\n\n<ArticleRow page="post" />\n\n';
    const tagged = (flag: boolean, source: string) => {
      writeIndex(flag, "en", source);
      const meta = yaml.parse(fs.readFileSync(path.join(project, blog, "site.yaml"), "utf8"));
      meta.pages.plain.topics = ["topic"];
      put(`${blog}/site.yaml`, yaml.stringify(meta));
    };
    // A nonwrapped sibling is projected with both articles and their shared inclusive count.
    tagged(true, prefix + '<ArticleRow page="plain" />');
    expect(projection(loadSitePageSource("blog", "index"))?.rows.map(row => row.href)).toEqual(["/s/blog/post", "/s/blog/plain"]);
    expect(projection(loadSitePageSource("blog", "index"))?.concepts.every(concept => concept.count === 2)).toBe(true);
    for (const wrapper of ['<>\n  <ArticleRow page="plain" />\n</>', '<><ArticleRow page="plain" /></>']) {
      const source = prefix + wrapper;
      tagged(true, source);
      expect(projection(source)).toBeUndefined();
      const html = await route();
      expect(html).not.toContain("data-site-taxonomy");
      const siblings: string[] = [];
      visit(fromHtml(html, { fragment: true }), "element", node => {
        if (node.tagName !== "article") return;
        for (const child of node.children) {
          if (child.type === "element" && Object.hasOwn(child.properties, "dataSiteArticleRow")) {
            siblings.push(String(child.properties.href));
          }
        }
      });
      expect(siblings).toEqual(["/s/blog/post", "/s/blog/plain"]);
      // The actual signed-out rendered legacy index, including both cards, is unchanged.
      tagged(false, source);
      expect(await route()).toBe(html);
    }
    // A fragment inside a genuinely nontransparent note cannot become a direct sibling;
    // the note's article remains out of the public semantic projection.
    tagged(true, prefix + ':::ru\n<>\n  <ArticleRow page="plain" />\n</>\n:::\n');
    expect(projection(loadSitePageSource("blog", "index"))?.rows.map(row => row.href)).toEqual(["/s/blog/post"]);
    expect(projection(loadSitePageSource("blog", "index"))?.concepts.every(concept => concept.count === 1)).toBe(true);
  });

  it("falls back when a previously tagged article becomes private without reusing old counts", async () => {
    writeIndex(true);
    expect((await route())).toContain('data-taxonomy-tag="topic"');
    const meta = yaml.parse(fs.readFileSync(path.join(project, blog, "site.yaml"), "utf8"));
    meta.pages.post.visibility = "private";
    put(`${blog}/site.yaml`, yaml.stringify(meta));
    expect(projection()).toBeUndefined();
    const html = await route();
    expect(html).not.toContain("data-site-taxonomy");
    expect(html).not.toContain("Article post");
    expect(html).toContain("Article plain");
  });
});
