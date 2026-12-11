import { describe, test } from "node:test";
import assert from "node:assert/strict";
import yaml from "yaml";
import { validateSiteContent } from "../lib/sites";
import { canEnterSite, siteAssetAccess, siteEntryHref, siteEntryPage, siteListedPublicly, sitePageOwnLabel, sitePageView, siteStateLabel } from "../lib/site-access";

const NOW = Date.parse("2027-01-05T12:00:00Z");
const site = (src: string) => validateSiteContent(yaml.parse(src));
const anon = { isTeam: false };
const team = { email: "ed@x.com", isTeam: true };
const friend = { email: "friend@x.com", isTeam: false };
const stranger = { email: "other@x.com", isTeam: false };

const PUBLIC = site(`
title: Blog
visibility: public
navigation:
  - { title: Home, page: index }
  - { title: Calc, page: calc }
  - { title: New, page: new-post }
pages:
  calc: { visibility: unlisted }
  new-post: { draft: true }
  soon: { opensAt: 2027-01-10 }
  review:
    visibility: private
    sharedWith: [Friend@X.com]
`);

describe("site page access (#73)", () => {
  test("public page: everyone, indexed, in the menu", () => {
    const v = sitePageView(PUBLIC, "index", anon, NOW)!;
    assert.equal(v.visibility, "public");
    assert.equal(v.indexable, true);
    assert.equal(v.listed, true);
    assert.equal(siteStateLabel(v), null);
  });

  test("unlisted page in a public site: anyone with the link, not indexed, not in the menu", () => {
    const v = sitePageView(PUBLIC, "calc", anon, NOW)!;
    assert.equal(v.visibility, "unlisted");
    assert.equal(v.indexable, false);
    assert.equal(v.listed, false);
    assert.equal(sitePageView(PUBLIC, "calc", team, NOW)!.listed, true);
  });

  test("draft: only the team, whatever the visibility", () => {
    assert.equal(sitePageView(PUBLIC, "new-post", anon, NOW), null);
    assert.equal(sitePageView(PUBLIC, "new-post", friend, NOW), null);
    const v = sitePageView(PUBLIC, "new-post", team, NOW)!;
    assert.equal(siteStateLabel(v), "Draft");
    assert.equal(v.indexable, false);
  });

  test("scheduled: the team until it opens, then everyone", () => {
    assert.equal(sitePageView(PUBLIC, "soon", anon, NOW), null);
    assert.equal(siteStateLabel(sitePageView(PUBLIC, "soon", team, NOW)!), "Opens 2027-01-10");
    assert.ok(sitePageView(PUBLIC, "soon", anon, Date.parse("2027-01-10T00:00:00Z")));
  });

  test("private page: the team and the people it is shared with (emails normalized)", () => {
    assert.equal(sitePageView(PUBLIC, "review", anon, NOW), null);
    assert.equal(sitePageView(PUBLIC, "review", stranger, NOW), null);
    assert.equal(sitePageView(PUBLIC, "review", friend, NOW)!.indexable, false);
    assert.equal(siteStateLabel(sitePageView(PUBLIC, "review", team, NOW)!), "Private");
  });

  test("a draft site hides every page and its assets from everyone but the team", () => {
    const s = site(`title: S\nvisibility: public\ndraft: true\nnavigation: []\n`);
    assert.equal(sitePageView(s, "index", anon, NOW), null);
    assert.equal(canEnterSite(s, anon, NOW), false);
    assert.equal(canEnterSite(s, team, NOW), true);
    assert.equal(siteAssetAccess(s, null, NOW), "denied");
    assert.equal(siteAssetAccess(s, team, NOW), "allowed");
    assert.equal(siteListedPublicly(s, NOW), false);
  });

  test("public listings link to the home page, or to the first findable menu page while it is link-only", () => {
    const open = site(`title: S\nvisibility: public\nnavigation: [{ title: Home, page: index }]\n`);
    assert.equal(siteEntryPage(open, NOW), "index");
    assert.equal(siteEntryHref("s", open, NOW), "/s/s");
    const blog = site(`
title: S
visibility: public
navigation:
  - { title: About, page: index }
  - { title: Drafts, page: drafts }
  - { title: Members, page: members }
  - { title: Articles, page: articles }
pages:
  index: { visibility: unlisted }
  drafts: { draft: true }
  members: { access: members }
`);
    assert.equal(siteEntryPage(blog, NOW), "articles");
    assert.equal(siteEntryHref("s", blog, NOW), "/s/s/articles");
    assert.equal(siteListedPublicly(blog, NOW), true);
    const hidden = site(`title: S\nvisibility: public\nnavigation: [{ title: About, page: index }]\npages:\n  index: { visibility: unlisted }\n`);
    assert.equal(siteEntryPage(hidden, NOW), null);
    assert.equal(siteListedPublicly(hidden, NOW), false);
  });

  test("a page opens at the later of its own and its site's opensAt", () => {
    const s = site(`title: S\nvisibility: public\nopensAt: 2027-01-03\nnavigation: []\npages:\n  index: { opensAt: 2027-01-08 }\n`);
    assert.equal(sitePageView(s, "index", anon, NOW), null);
    assert.ok(canEnterSite(s, anon, NOW));
  });

  test("private site: the team and its shared people; page-level shares enter too, but only their page", () => {
    const s = site(`
title: S
visibility: private
sharedWith: [friend@x.com]
navigation: []
pages:
  extra: { sharedWith: [other@x.com] }
`);
    assert.equal(canEnterSite(s, anon, NOW), false);
    assert.equal(canEnterSite(s, friend, NOW), true);
    assert.equal(canEnterSite(s, stranger, NOW), true);
    assert.ok(sitePageView(s, "extra", stranger, NOW));
    assert.equal(sitePageView(s, "index", stranger, NOW), null);
    assert.ok(sitePageView(s, "index", friend, NOW));
    assert.equal(siteAssetAccess(s, null, NOW), "denied");
    assert.equal(siteAssetAccess(s, friend, NOW), "allowed");
    assert.equal(siteAssetAccess(s, { isTeam: false }, NOW), "denied");
  });

  test("an open public or unlisted site serves assets without sign-in", () => {
    assert.equal(siteAssetAccess(PUBLIC, null, NOW), "public");
    assert.equal(siteAssetAccess(site(`title: S\nvisibility: unlisted\nnavigation: []\n`), null, NOW), "public");
  });

  test("missing visibility is private: nobody but the team", () => {
    const s = site(`title: S\nnavigation: []\n`);
    assert.equal(canEnterSite(s, friend, NOW), false);
    assert.equal(sitePageView(s, "index", anon, NOW), null);
    assert.ok(sitePageView(s, "index", team, NOW));
  });
});

describe("site.yaml page settings validation (#73)", () => {
  test("a page can't be more open than its site", () => {
    assert.throws(() => site(`title: S\nvisibility: unlisted\nnavigation: []\npages:\n  a: { visibility: public }\n`), /more open than the site's "unlisted"/);
    assert.throws(() => site(`title: S\nnavigation: []\npages:\n  a: { visibility: unlisted }\n`), /more open than the site's "private"/);
  });

  test("sharedWith only on private sites and pages, and only email addresses (never echoed)", () => {
    assert.throws(() => site(`title: S\nvisibility: public\nsharedWith: [a@x.com]\nnavigation: []\n`), /only applies to a private site/);
    assert.throws(() => site(`title: S\nvisibility: public\nnavigation: []\npages:\n  a: { sharedWith: [a@x.com] }\n`), /only applies to a private page/);
    assert.throws(
      () => site(`title: S\nvisibility: private\nsharedWith: [not-an-email]\nnavigation: []\n`),
      (e: Error) => /sharedWith"\[0\] must be an email address/.test(e.message) && !e.message.includes("not-an-email")
    );
  });

  test("draft, opensAt and unknown keys are checked", () => {
    assert.throws(() => site(`title: S\ndraft: yes please\nnavigation: []\n`), /site.yaml: draft must be true or false/);
    assert.throws(() => site(`title: S\nnavigation: []\npages:\n  a: { opensAt: soon }\n`), /site.yaml: pages.a.opensAt must be a date/);
    assert.throws(() => site(`title: S\nnavigation: []\npages:\n  a: { hidden: true }\n`), /pages.a.hidden is not a page setting/);
    assert.throws(() => site(`title: S\nnavigation: []\npages:\n  "../x": {}\n`), /invalid page slug/);
  });

  test("valid settings parse, with emails normalized and deduplicated", () => {
    const s = site(`title: S\nvisibility: private\nsharedWith: [A@x.com, a@x.com]\nopensAt: 2027-02-01\nnavigation: []\npages:\n  a: { draft: true }\n`);
    assert.deepEqual(s.sharedWith, ["a@x.com"]);
    assert.equal(s.opensAt, "2027-02-01");
    assert.deepEqual(s.pages, { a: { draft: true } });
  });
});

describe("labels for the team mark only what differs from the site", () => {
  test("pages that follow an unlisted or draft site get no label; their own state does", () => {
    const unlisted = site(`title: S\nvisibility: unlisted\nnavigation: []\npages:\n  a: { draft: true }\n  b: { visibility: private }\n`);
    assert.equal(sitePageOwnLabel(unlisted, sitePageView(unlisted, "index", team, NOW)!, NOW), null);
    assert.equal(sitePageOwnLabel(unlisted, sitePageView(unlisted, "a", team, NOW)!, NOW), "Draft");
    assert.equal(sitePageOwnLabel(unlisted, sitePageView(unlisted, "b", team, NOW)!, NOW), "Private");
    const draft = site(`title: S\nvisibility: public\ndraft: true\nnavigation: []\npages:\n  c: { visibility: unlisted }\n`);
    assert.equal(sitePageOwnLabel(draft, sitePageView(draft, "index", team, NOW)!, NOW), null);
    assert.equal(sitePageOwnLabel(draft, sitePageView(draft, "c", team, NOW)!, NOW), "Unlisted");
    assert.equal(sitePageOwnLabel(PUBLIC, sitePageView(PUBLIC, "calc", team, NOW)!, NOW), "Unlisted");
  });
});

