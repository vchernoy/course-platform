import assert from "node:assert/strict";
import { describe, it } from "node:test";
import yaml from "yaml";
import { parseLanguage, parsePages } from "../lib/site-page-settings";

const error = (run: () => unknown, text: string) => assert.throws(run, { message: `site.yaml: ${text}` });
const KEYS = "visibility, draft, opensAt, sharedWith, access, language, image, date, updated, canonical, originals, topics";

describe("pages: in site.yaml", () => {
  it("reads every setting, in the same order whatever the order in the file", () => {
    const settings = {
      originals: ["https://example.com/a"], canonical: " https://example.com/fees ", updated: "2026-05-02", date: " 2026-05-01 ", image: "assets/a.png", language: "ru",
      access: "members", sharedWith: ["A@example.com"], topics: ["x"], opensAt: "2027-01-10", draft: true, visibility: " private ",
    };
    assert.deepEqual(Object.entries(parsePages({ fees: settings }, "public")!.fees!), [
      ["draft", true], ["opensAt", "2027-01-10"], ["visibility", "private"], ["sharedWith", ["a@example.com"]], ["access", { kind: "members" }], ["language", "ru"], ["image", "a.png"],
      ["date", "2026-05-01"], ["updated", "2026-05-02"], ["canonical", "https://example.com/fees"], ["originals", ["https://example.com/a"]],
    ]);
    assert.equal(parsePages(undefined, "public"), undefined);
    assert.deepEqual(parsePages({ index: {}, constructor: { draft: false } }, "public"), { index: {}, constructor: {} });
  });

  it("a page can only narrow the site's visibility", () => {
    const visibility = (page: string, site: "private" | "unlisted" | "public") => parsePages({ fees: { visibility: page } }, site)!.fees!.visibility;
    const ranks = ["private", "unlisted", "public"] as const;
    for (const [i, site] of ranks.entries()) {
      for (const [j, page] of ranks.entries()) {
        if (j <= i) assert.equal(visibility(page, site), page);
        else error(() => visibility(page, site), `pages.fees.visibility "${page}" is more open than the site's "${site}"; a page can only narrow it`);
      }
    }
  });

  it("sharedWith goes by the page's own visibility, else the site's", () => {
    const shared = (settings: object, site: "private" | "public") => parsePages({ fees: { sharedWith: ["a@example.com"], ...settings } }, site)!.fees!.sharedWith;
    assert.deepEqual(shared({}, "private"), ["a@example.com"]);
    assert.deepEqual(shared({ visibility: "private" }, "public"), ["a@example.com"]);
    error(() => shared({}, "public"), "pages.fees.sharedWith only applies to a private page (visibility: private)");
  });

  it("skips a page that only has topics, and checks one that has more", () => {
    assert.deepEqual(parsePages({ "Bad Slug": { topics: 1 }, fees: { topics: ["x"] } }, "public"), {});
    error(() => parsePages({ "Bad Slug": { topics: 1, draft: true } }, "public"), '"pages" has an invalid page slug "Bad Slug"');
    error(() => parsePages({ fees: { topics: 1, draft: "no" } }, "public"), "pages.fees.draft must be true or false");
  });

  it("refuses what isn't a mapping of pages to known settings", () => {
    for (const bad of [null, [], "fees", 1]) error(() => parsePages(bad, "public"), '"pages" must be a mapping of page slug to settings');
    for (const bad of [null, [], "draft", true]) error(() => parsePages({ fees: bad }, "public"), `pages.fees must be a mapping (${KEYS})`);
    error(() => parsePages({ fees: { hidden: true, draft: 1 } }, "public"), `pages.fees.hidden is not a page setting (use ${KEYS})`);
    // Written in YAML, these are keys like any other.
    error(() => parsePages(yaml.parse("fees: { __proto__: { visibility: public } }"), "private"), `pages.fees.__proto__ is not a page setting (use ${KEYS})`);
    error(() => parsePages(yaml.parse("__proto__: { draft: true }"), "private"), '"pages" has an invalid page slug "__proto__"');
  });

  it("reports the first problem: page by page, then setting by setting", () => {
    const wrong = { visibility: null, draft: null, opensAt: null, sharedWith: null, access: null, language: null, image: null, date: null };
    error(() => parsePages({ a: wrong, "Bad Slug": {} }, "public"), "pages.a.draft must be true or false");
    error(() => parsePages({ a: { ...wrong, draft: true } }, "public"), "pages.a.opensAt must be a date (YYYY-MM-DD) or a date-time with an offset (2027-01-10T09:00:00-08:00)");
    error(() => parsePages({ a: { ...wrong, draft: true, opensAt: "2027-01-10" } }, "public"), "pages.a.visibility must be one of: private | public | unlisted");
    error(() => parsePages({ a: { ...wrong, draft: true, opensAt: "2027-01-10", visibility: undefined } }, "public"), "pages.a.sharedWith must be a list of email addresses");
    error(() => parsePages({ a: { access: null, language: null } }, "public"), "pages.a.access must be public, members, group:<id>, or a list of group:<id>");
    error(() => parsePages({ a: { language: null, image: null } }, "public"), 'pages.a.language must be "en" or "ru"');
    error(() => parsePages({ a: { image: null, date: null } }, "public"), "pages.a.image must be a file path under assets/, such as previews/page.png");
  });

  it("language: en or ru exactly", () => {
    assert.deepEqual([parseLanguage("en", "x"), parseLanguage("ru", "x"), parseLanguage(undefined, "x")], ["en", "ru", undefined]);
    for (const bad of [null, "", "EN", " en", "de", ["en"]]) error(() => parseLanguage(bad, '"language"'), '"language" must be "en" or "ru"');
  });
});
