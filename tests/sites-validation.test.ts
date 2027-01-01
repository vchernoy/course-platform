import assert from "node:assert/strict";
import { describe, it } from "node:test";
import yaml from "yaml";
import { sitePageLanguage, validateSiteContent } from "../lib/sites";

describe("validateSiteContent", () => {
  it("accepts minimal valid site.yaml shape", () => {
    const meta = validateSiteContent({
      title: "Hello",
      visibility: "public",
      navigation: [
        { title: "Home", page: "index" },
        { title: "About", page: "about" },
      ],
    });
    assert.equal(meta.title, "Hello");
    assert.equal(meta.visibility, "public");
    assert.equal(meta.navigation.length, 2);
  });

  it("defaults visibility omitted", () => {
    const meta = validateSiteContent({
      title: "T",
      navigation: [],
    });
    assert.equal(meta.visibility, undefined);
  });

  it("rejects invalid visibility", () => {
    assert.throws(
      () =>
        validateSiteContent({
          title: "T",
          visibility: "secret",
          navigation: [],
        }),
      /"visibility" must be one of/
    );
  });

  it("requires navigation array", () => {
    assert.throws(
      () =>
        validateSiteContent({
          title: "T",
        }),
      /"navigation" is required/
    );
  });

  it("a hole in the navigation is an error, not an entry that is missing later", () => {
    const navigation = Object.assign([{ title: "Home", page: "index" }], { length: 2 });
    assert.throws(() => validateSiteContent({ title: "T", navigation }), { message: "site.yaml: navigation[1] must be an object" });
  });

  it("rejects bad nav page slug", () => {
    assert.throws(
      () =>
        validateSiteContent({
          title: "T",
          navigation: [{ title: "X", page: "Bad_Slug" }],
        }),
      /page must be "index" or a safe slug/
    );
  });

  it("accepts language en or ru, and nothing else", () => {
    const base = { title: "Hello", navigation: [{ title: "Home", page: "index" }] };
    assert.equal(validateSiteContent({ ...base, language: "ru" }).language, "ru");
    assert.equal(validateSiteContent(base).language, undefined);
    assert.throws(() => validateSiteContent({ ...base, language: "de" }), /language/);
    // One page in Russian, the rest English (the default).
    const mixed = validateSiteContent({ ...base, visibility: "public", pages: { index: { language: "ru" } } });
    assert.equal(sitePageLanguage(mixed, "index"), "ru");
    assert.equal(sitePageLanguage(mixed, "fund-fees"), "en");
    assert.equal(sitePageLanguage(validateSiteContent({ ...base, language: "ru" }), "x"), "ru");
    assert.throws(() => validateSiteContent({ ...base, pages: { index: { language: "fr" } } }), /language/);
  });

  it("accepts an article's dates, canonical link and old addresses (#47)", () => {
    const base = { title: "Hello", navigation: [{ title: "Home", page: "index" }] };
    const page = (settings: Record<string, unknown>) => validateSiteContent({ ...base, pages: { fees: settings } }).pages?.fees;
    // As site.yaml has them: YAML 1.2 keeps an unquoted date as text.
    const fromYaml = yaml.parse("date: 2026-05-01\nupdated: 2026-05-01\ncanonical: https://example.com/fees\noriginals: [https://example.com/a]\n");
    assert.deepEqual(page(fromYaml), {
      date: "2026-05-01", updated: "2026-05-01", canonical: "https://example.com/fees", originals: ["https://example.com/a"],
    });
    assert.deepEqual(page({ draft: true }), { draft: true });
    assert.deepEqual(page({ updated: "2026-05-01" }), { updated: "2026-05-01" });

    for (const date of ["2026-02-29", "2026-13-01", "May 1, 2026", "2026-5-1", "2026-05-01T09:00:00Z", 2026, null, ""]) {
      assert.throws(() => page({ date }), /site\.yaml: pages\.fees\.date must be a real date written as YYYY-MM-DD/, String(date));
      assert.throws(() => page({ updated: date }), /pages\.fees\.updated must be a real date/, String(date));
    }
    assert.throws(() => page({ date: "2026-05-02", updated: "2026-05-01" }), /pages\.fees\.updated \(2026-05-01\) is before pages\.fees\.date \(2026-05-02\)/);

    for (const url of ["http://example.com/a", "//example.com/a", "/s/blog/fees", "example.com", "https://", "https:\\\\example.com", "https://a b.com/", "https://user:pw@example.com/", "javascript:alert(1)", 7, null]) {
      assert.throws(() => page({ canonical: url }), /pages\.fees\.canonical must be a full https:\/\/ address/, String(url));
      assert.throws(() => page({ originals: ["https://example.com/a", url] }), /pages\.fees\.originals\[1\] must be a full https:\/\/ address/, String(url));
    }
    assert.throws(() => page({ originals: "https://example.com/a" }), /pages\.fees\.originals must be a list/);
    assert.throws(() => page({ originals: ["https://example.com/a", "https://example.com/a"] }), /lists https:\/\/example\.com\/a twice/);
  });

  it("accepts a page's link preview picture under assets/, and rejects other paths", () => {
    const base = { title: "Hello", navigation: [{ title: "Home", page: "index" }] };
    const image = (value: unknown) => validateSiteContent({ ...base, pages: { index: { image: value } } }).pages?.index?.image;
    assert.equal(image("previews/home.png"), "previews/home.png");
    assert.equal(image("hero.JPG"), "hero.JPG");
    // The same path as written in a page (../assets/…) or with assets/ in front.
    assert.equal(image("../assets/hero.jpg"), "hero.jpg");
    assert.equal(image("assets/previews/a.jpeg"), "previews/a.jpeg");
    for (const bad of ["/etc/passwd.png", "../secret.png", "previews/../../x.png", "a b.png", "", 3, "hero.webp", "hero.svg"]) {
      assert.throws(() => image(bad), /image/, String(bad));
    }
  });
});

describe("the fields of site.yaml together", () => {
  const navigation = [{ title: " Articles ", page: " articles " }];

  it("reports the first problem, in a fixed order whatever the order in the file", () => {
    // Everything is wrong. Putting right what each error names brings up the next one.
    const o: Record<string, unknown> = {
      pages: 1, redirects: 1, articleNavigation: 1, sharedWith: 1, access: 1, opensAt: 1, draft: 1, messenger: 1, language: 1, mountPages: 1, mountTranslations: 1, mount: 1, navigation: 1, visibility: 1, title: 1,
    };
    const steps: [string, string, unknown][] = [
      ["title", '"title" is required and must be a non-empty string', " T "],
      ["visibility", '"visibility" must be one of: private | public | unlisted', " private "],
      ["navigation", '"navigation" must be an array', navigation],
      ["mount", "mount must be site/section", "investing/ru"],
      ["mountTranslations", "mountTranslations must be a list of unique page ids", ["fees"]],
      ["mountPages", "mountPages must be a mapping", { articles: "index" }],
      ["language", '"language" must be "en" or "ru"', "ru"],
      ["messenger", '"messenger" must be a Messenger link like m.me/YourPage or m.me/YourPage?ref=Support', "m.me/Page"],
      ["draft", "draft must be true or false", true],
      ["opensAt", "opensAt must be a date (YYYY-MM-DD) or a date-time with an offset (2027-01-10T09:00:00-08:00)", "2027-01-10"],
      ["access", '"access" must be public, members, group:<id>, or a list of group:<id>', "members"],
      ["sharedWith", '"sharedWith" must be a list of email addresses', ["A@example.com"]],
      ["articleNavigation", "articleNavigation requires a navigation index and unique article page slugs", { index: "articles", pages: ["fees"], taxonomy: true, shareInputs: ["fees"] }],
      ["redirects", "redirects must map page slugs to site/page", { old: "other/page" }],
      ["pages", '"pages" must be a mapping of page slug to settings', { fees: { draft: true } }],
    ];
    for (const [key, message, right] of steps) {
      assert.throws(() => validateSiteContent(o), { message: `site.yaml: ${message}` });
      o[key] = right;
    }
    const meta = validateSiteContent(o);
    assert.deepEqual(Object.entries(meta), [
      ["mount", "investing/ru"], ["mountPages", { articles: "index" }], ["mountTranslations", ["fees"]], ["title", "T"], ["navigation", [{ title: "Articles", page: "articles" }]], ["visibility", "private"],
      ["language", "ru"], ["messenger", "https://m.me/Page"], ["draft", true], ["opensAt", "2027-01-10"], ["access", { kind: "members" }], ["sharedWith", ["a@example.com"]],
      ["articleNavigation", { index: "articles", pages: ["fees"], shareInputs: ["fees"], taxonomy: true }], ["redirects", { old: "other/page" }], ["pages", { fees: { draft: true } }],
    ]);
    assert.deepEqual(Object.keys(meta.articleNavigation!), ["index", "pages", "shareInputs", "taxonomy"]);
    assert.deepEqual(Object.keys(validateSiteContent({ title: "T", navigation: [] })), ["title", "navigation"]);
  });

  it("without a visibility the site is private: it can be shared, and its pages can't be more open", () => {
    const site = (rest: object) => validateSiteContent({ title: "T", navigation: [], ...rest });
    assert.deepEqual(site({ sharedWith: ["a@example.com"] }).sharedWith, ["a@example.com"]);
    assert.throws(() => site({ pages: { fees: { visibility: "unlisted" } } }), /"unlisted" is more open than the site's "private"/);
    for (const visibility of ["public", "unlisted"]) assert.throws(() => site({ visibility, sharedWith: [] }), /"sharedWith" only applies to a private site/);
    for (const key of ["visibility", "draft", "opensAt", "access", "sharedWith", "pages"]) assert.throws(() => site({ [key]: null }), new RegExp(key), key);
  });

  it("names the navigation item that is wrong", () => {
    const error = (item: unknown, text: string) =>
      assert.throws(() => validateSiteContent({ title: "T", navigation: [{ title: "Home", page: "index" }, item] }), { message: `site.yaml: navigation[1]${text}` });
    error(null, " must be an object");
    error([], ".title must be a non-empty string");
    error({ title: "A", page: " " }, ".page must be a non-empty string");
    error({ title: "A", page: "../a" }, '.page must be "index" or a safe slug, got "../a"');
  });
});
