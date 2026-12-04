import assert from "node:assert/strict";
import { describe, it } from "node:test";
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
});
