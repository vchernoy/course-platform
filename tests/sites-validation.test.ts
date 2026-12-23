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
