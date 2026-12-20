import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ArticleNavigation } from "../components/site/ArticleNavigation";
import { validateSiteContent, type SiteMeta } from "../lib/sites";

const site: SiteMeta = {
  title: "Publication", visibility: "public", language: "ru",
  navigation: [{ page: "articles", title: "Статьи" }],
  articleNavigation: { index: "articles", pages: ["fees"] },
};
const render = (meta: SiteMeta, page = "fees") =>
  renderToStaticMarkup(<ArticleNavigation site={meta} slug="test" page={page} now={1} />);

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
