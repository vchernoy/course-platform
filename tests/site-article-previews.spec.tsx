import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { compileSitePageMdx } from "../lib/mdx-site-compile";
import { buildSiteAssetIndex } from "../lib/asset-index";

let root: string;
let restoreCwd: () => void;

function put(file: string, text: string) {
  const dst = path.join(root, file);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, text);
}

const site = "remote/content/sites/blog";
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "site-article-previews-")));
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
  restoreCwd = () => cwd.mockRestore();
  put("config/sources.yaml", "customers:\n  - id: demo\n    sources:\n      - dir: remote\n");
  put(`${site}/site.yaml`, [
    "title: Blog", "visibility: public", "navigation: []", "pages:",
    "  post: { image: previews/post.png }",
    "  fallback: { image: previews/fallback.jpg }",
    "  draft: { draft: true, image: previews/draft.png }",
    "  unlisted: { visibility: unlisted }",
    "  members: { access: members }",
    "",
  ].join("\n"));
  for (const [slug, copy] of [
    ["index", "# Blog"],
    ["post", "# Post about savings\n\nThis intro comes from the article."],
    ["fallback", "# No small file\n\nFallback description."],
    ["plain", "# No artwork\n\nPlain description."],
    ["draft", "# Private draft headline\n\nUnpublished preview."],
    ["unlisted", "# Unlisted headline"],
    ["members", "# Member headline"],
  ]) put(`${site}/pages/${slug}.mdx`, copy + "\n");
  for (const f of ["post.png", "post.thumb.jpg", "fallback.jpg", "draft.png", "draft.thumb.jpg"]) {
    put(`${site}/assets/previews/${f}`, f); // Existing paths suffice for server markup.
  }
});

afterEach(() => {
  restoreCwd();
  fs.rmSync(root, { recursive: true, force: true });
});

const render = async (source: string, pageSlug: string, preview = false) =>
  renderToStaticMarkup(await compileSitePageMdx({ siteSlug: "blog", pageSlug, source, preview }));

describe("site article previews", () => {
  it("renders the opted-in cover from the page image setting in public and editor views", async () => {
    for (const preview of [false, true]) {
      const html = await render('# Post\n\n<ArticleCover alt="Savings illustration" />', "post", preview);
      expect(html).toContain('data-site-article-cover=""');
      expect(html).toContain('src="/api/site-assets/blog/previews/post.png"');
      expect(html).toContain('alt="Savings illustration"');
      expect(html).toContain('width="1200" height="630"');
    }
    expect(await render("# Unchanged article", "post")).not.toContain("data-site-article-cover");
    expect(await render("<ArticleCover />", "plain")).not.toContain("data-site-article-cover");
  });

  it("builds one link with the article’s metadata and lazy-loads its smaller image", async () => {
    const html = await render('<ArticleRow page="post" />', "index");
    expect(html.match(/<a\b/g)).toHaveLength(1);
    expect(html).toContain('href="/s/blog/post"');
    expect(html).toContain('aria-label="Post about savings"');
    expect(html).toContain('src="/api/site-assets/blog/previews/post.thumb.jpg"');
    expect(html).toContain('alt=""');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('width="144" height="76"');
    expect(html).toContain("This intro comes from the article.");
    expect(html).not.toContain("opengraph-image");
  });

  it("allows index copy overrides and falls back to the full cover or a text-only link", async () => {
    const custom = await render('<ArticleRow page="fallback" title="Short title" summary="Curated summary" note="Calculator" />', "index");
    expect(custom).toContain("Short title");
    expect(custom).toContain("Curated summary");
    expect(custom).toContain("Calculator");
    expect(custom).toContain('src="/api/site-assets/blog/previews/fallback.jpg"');
    expect(custom).not.toContain("Fallback description.");
    const plain = await render('<ArticleRow page="plain" />', "index");
    expect(plain).toContain('href="/s/blog/plain"');
    expect(plain).toContain("Plain description.");
    expect(plain).not.toContain("<img");
  });

  it("follows a moved article's title, image and canonical URL without changing adjacent local rows", async () => {
    const destination = "remote/content/sites/magazine";
    fs.appendFileSync(path.join(root, site, "site.yaml"), "redirects:\n  original: magazine/new-name\n");
    put(`${destination}/site.yaml`, [
      "title: Magazine", "visibility: public", "navigation: []", "pages:",
      "  new-name: { image: previews/cover.png }",
    ].join("\n"));
    put(`${destination}/pages/index.mdx`, "# Magazine");
    put(`${destination}/pages/new-name.mdx`, "# Updated title\n\nNew description.");
    put(`${destination}/assets/previews/cover.png`, "cover");
    put(`${destination}/assets/previews/cover.thumb.jpg`, "thumbnail");
    const rows = '<ArticleRow page="original" note="In English" />\n\n<ArticleRow page="post" />';
    for (const preview of [false, true]) {
      const html = await render(rows, "index", preview);
      expect(html).toContain('href="/s/magazine/new-name"');
      expect(html).toContain('aria-label="Updated title"');
      expect(html).toContain('src="/api/site-assets/magazine/previews/cover.thumb.jpg"');
      expect(html).toContain("New description.");
      expect(html).toContain("In English");
      expect(html).toContain('href="/s/blog/post"');
      expect(html).not.toContain("/s/blog/original");
    }
  });

  it("does not expose a moved article when its destination becomes restricted", async () => {
    const destination = "remote/content/sites/magazine";
    fs.appendFileSync(path.join(root, site, "site.yaml"), "redirects:\n  original: magazine/closed\n");
    put(`${destination}/site.yaml`, "title: Magazine\nvisibility: public\nnavigation: []\npages:\n  closed: { access: members }\n");
    put(`${destination}/pages/index.mdx`, "# Magazine");
    put(`${destination}/pages/closed.mdx`, "# Members only");
    const html = await render('<ArticleRow page="original" title="Hidden" />', "index");
    expect(html).not.toContain("data-site-article-row");
    expect(html).not.toContain("Hidden");
  });

  it("does not render rows for missing or non-public pages", async () => {
    const source = ["draft", "unlisted", "members", "missing", "../elsewhere"].map((slug) =>
      `<ArticleRow page="${slug}" title="Do not list" />`
    ).join("\n\n");
    const html = await render(source, "index");
    expect(html).not.toContain("data-site-article-row");
    expect(html).not.toContain("Do not list");
  });

  it("indexes the cover and its optional thumbnail as the owning page's assets", () => {
    const index = buildSiteAssetIndex("blog");
    for (const f of ["previews/draft.png", "previews/draft.thumb.jpg"]) {
      expect(index.uses.get(f)).toEqual([{ kind: "page", page: "draft" }]);
      expect(index.shared.has(f)).toBe(false);
    }
  });
});

it("keeps the complete public index and anchor targets available before topic filtering hydrates", async () => {
  const source = '# Index\n\n<ArticleTopics />\n\n## Налоги\n\n<ArticleRow page="post" steps="Start=1" keywords="ETF" />\n\n<ArticleRow page="members" steps="Private=2" keywords="secret" />\n\n## Funds\n\n<ArticleRow page="plain" />';
  const html = renderToStaticMarkup(await compileSitePageMdx({ siteSlug: "blog", source, language: "ru" }));
  expect(html).toMatch(/<div data-site-article-topics="" hidden="">.*Поиск по статьям.*aria-label="Тема".*<\/div>\s*<h2 id="налоги">/);
  expect(html).toContain('data-progress-id="/s/blog/post"');
  expect(html).toContain('data-steps="Start=1"');
  expect(html).toContain('data-keywords="ETF"');
  expect(html).not.toMatch(/Private|secret/);
  expect(html).toMatch(/<\/h2>\s*<a [^>]*data-site-article-row/);
  expect(html).toContain('id="funds"');
  expect(html.match(/data-site-article-row/g)).toHaveLength(2);
  expect(html).not.toContain("Member headline");
});

it("offers the larger cover to the cards of a filterable index only", async () => {
  const name = "a".repeat(64);
  put("generated/site-og-images.json", JSON.stringify({ "blog/post": `${name}.jpg` }));
  const row = '<ArticleRow page="post" />';
  const cards = await render(`<ArticleTopics />\n\n## Savings\n\n${row}`, "index");
  expect(cards).toContain(`srcSet="/api/site-assets/blog/previews/post.thumb.jpg 288w, /site-og/${name}-640.jpg 640w"`);
  expect(cards).toContain('src="/api/site-assets/blog/previews/post.thumb.jpg"');
  expect(await render(row, "index")).not.toContain("srcSet");
});
