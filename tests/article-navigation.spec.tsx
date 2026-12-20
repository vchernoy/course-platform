import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ArticleNavigation } from "../components/site/ArticleNavigation";
import { validateSiteContent, type SiteMeta } from "../lib/sites";

const site: SiteMeta = {
  title: "Publication", visibility: "public", language: "ru",
  navigation: [{ page: "articles", title: "Статьи" }],
  articleNavigation: { index: "articles", pages: ["fees"] },
};
const render = (meta: SiteMeta, page = "fees", headline = "Комиссии") =>
  renderToStaticMarkup(<ArticleNavigation site={meta} slug="test" page={page} now={1} headline={headline} />);

it("renders localized ancestors and a copy action only on public articles", () => {
  const html = render(validateSiteContent(site));
  expect(html).toContain('href="/s/test"');
  expect(html).toContain('href="/s/test/articles"');
  expect(html).toContain("Копировать ссылку");
  expect(render(site, "articles")).toBe("");
  expect(render({ ...site, articleNavigation: undefined })).toBe("");
  for (const id of ["fees", "articles", "index"]) {
    for (const setting of [{ draft: true }, { access: "members" }, { visibility: "unlisted" }, { visibility: "private" }]) {
      expect(render(validateSiteContent({ ...site, pages: { [id]: setting } }))).toBe("");
    }
  }
});

it("rejects missing menus, duplicate, unsafe and circular article IDs", () => {
  for (const pages of [["../page"], ["fees", "fees"], ["articles"], "fees"]) {
    expect(() => validateSiteContent({ ...site, articleNavigation: { index: "articles", pages } })).toThrow();
  }
  expect(() => validateSiteContent({ ...site, navigation: [] })).toThrow();
});

it("publishes only public paths and escapes the article headline inside JSON-LD", () => {
  const headline = 'Fees </script><script>alert("x")</script>';
  const html = render(validateSiteContent(site), "fees", headline);
  expect(html).not.toContain("<script>alert");
  const json = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)?.[1];
  const base = (process.env.SITE_URL || "https://activepress.app").replace(/\/+$/, "") + "/s/test";
  expect(JSON.parse(json!)["@graph"]).toEqual([
    { "@type": "Article", headline, inLanguage: "ru", url: base + "/fees", mainEntityOfPage: base + "/fees" },
    { "@type": "BreadcrumbList", itemListElement: [
      { "@type": "ListItem", position: 1, name: "Главная", item: base },
      { "@type": "ListItem", position: 2, name: "Статьи", item: base + "/articles" },
      { "@type": "ListItem", position: 3, name: headline, item: base + "/fees" },
    ] },
  ]);
});

it("only includes public steps from literal index cards for the current article", async () => {
  const { articleGuides } = await import("../lib/article-guides");
  const source = [
    '<ArticleTopics />',
    '<ArticleRow page="future" steps="Plan=1" />',
    '<ArticleRow page="two" steps="Plan=3|Other=1" />',
    '<ArticleRow page="one" steps="Plan=2" />',
    '```md\n<ArticleRow page="hidden" steps="Plan=2" />\n```',
  ].join("\n\n");
  expect(articleGuides(source, id => id !== "future", "one")).toEqual([{ title: "Plan", pages: ["one", "two"] }]);
});
