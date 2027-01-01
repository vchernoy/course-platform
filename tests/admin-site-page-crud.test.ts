import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it } from "node:test";
import yaml from "yaml";
import {
  assignmentGrantsSiteSlug,
  canAdminMutateSiteFromConfig,
  validateAdminsContent,
  type AdminAssignment,
} from "../lib/admins";
import {
  buildStarterSitePageMdx,
  planCreateSitePage,
  planDeleteSitePage,
  planHideSitePage,
  tryReadSiteMetaFromYaml,
  validateNewSitePageSlug,
  validatePageTitle,
  type CreateSitePageInput,
} from "../lib/admin-site-page-crud";
import { writeContentChanges, type ContentPlan } from "../lib/drafts/content-changes";
import {
  LOCAL_PUBLISH_BLOCKED_ON_VERCEL_MESSAGE,
  localPublishDisabledReason,
  sitePageFilesystemMutationBlockedReason,
} from "../lib/drafts/deployment-policy";
import { validateSiteContent, type SiteMeta, type SitePageSettings } from "../lib/sites";

function withEnv(vars: Record<string, string | undefined>, fn: () => void | Promise<void>) {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) {
    prev[key] = process.env[key];
    const val = vars[key];
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
  const done = fn();
  return Promise.resolve(done).finally(() => {
    for (const key of Object.keys(vars)) {
      const val = prev[key];
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });
}

function seedMinimalSite(projectRoot: string, siteSlug: string, navAbout: boolean) {
  const root = path.join(projectRoot, "content", "sites", siteSlug);
  const pagesDir = path.join(root, "pages");
  fs.mkdirSync(pagesDir, { recursive: true });
  fs.writeFileSync(path.join(pagesDir, "index.mdx"), "# Home\n\n", "utf8");
  const nav: SiteMeta["navigation"] = [{ title: "Home", page: "index" }];
  if (navAbout) nav.push({ title: "About", page: "about" });
  const meta: SiteMeta = {
    title: "Test site",
    visibility: "public",
    navigation: nav,
  };
  const yamlPath = path.join(root, "site.yaml");
  fs.writeFileSync(
    yamlPath,
    yaml.stringify({
      title: meta.title,
      visibility: meta.visibility,
      navigation: meta.navigation,
    }),
    "utf8"
  );
}

/** Plans a change and writes it to disk, as the actions do in local development. */
const onDisk = (root: string, site: string, plan: ContentPlan) => (plan.ok ? writeContentChanges(path.join(root, "content", "sites", site), plan.changes) : plan);
const createSitePageOnDisk = (root: string, site: string, input: CreateSitePageInput) => onDisk(root, site, planCreateSitePage(root, site, input));
const deleteSitePageOnDisk = (root: string, site: string, page: string) => onDisk(root, site, planDeleteSitePage(root, site, page));
const hideSitePageOnDisk = (root: string, site: string, page: string, hidden: boolean) => onDisk(root, site, planHideSitePage(root, site, page, hidden));

describe("validateNewSitePageSlug / validatePageTitle", () => {
  it("rejects index and invalid slugs", () => {
    assert.equal(validateNewSitePageSlug(""), "Page slug is required.");
    assert.equal(validateNewSitePageSlug("index"), 'The "index" page cannot be created here.');
    assert.match(validateNewSitePageSlug("opengraph-image") ?? "", /reserved for link previews/);
    assert.match(validateNewSitePageSlug("Bad") ?? "", /lowercase/);
    assert.equal(validateNewSitePageSlug("ok-page"), null);
  });

  it("rejects empty or huge titles", () => {
    assert.equal(validatePageTitle(""), "Title is required.");
    assert.equal(validatePageTitle("     "), "Title is required.");
    assert.match(validatePageTitle("a".repeat(241)) ?? "", /too long/);
    assert.equal(validatePageTitle("Hello"), null);
  });
});

describe("buildStarterSitePageMdx", () => {
  it("uses markdown H1 title", () => {
    assert.equal(buildStarterSitePageMdx("My title"), "# My title\n\n");
    // One line, and nothing in it reads as markup.
    assert.equal(buildStarterSitePageMdx(" A\n\n<b>  {x} $5 a_b "), "# A \\<b> \\{x\\} \\$5 a\\_b\n\n");
  });
});

describe("createSitePageOnDisk / deleteSitePageOnDisk", () => {
  it("creates mdx and optionally updates navigation", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "site-crud-"));
    try {
      const siteSlug = "test-site";
      seedMinimalSite(tmp, siteSlug, false);

      let r = createSitePageOnDisk(tmp, siteSlug, {
        title: "Stuff",
        slug: "stuff",
        addToNavigation: false,
      });
      assert.equal(r.ok, true);
      const mdxPath = path.join(tmp, "content", "sites", siteSlug, "pages", "stuff.mdx");
      assert.ok(fs.existsSync(mdxPath));
      let meta = tryReadSiteMetaFromYaml(tmp, siteSlug)!;
      assert.equal(meta.navigation.length, 1);

      r = createSitePageOnDisk(tmp, siteSlug, {
        title: "About",
        slug: "about",
        addToNavigation: true,
      });
      assert.equal(r.ok, true);
      meta = tryReadSiteMetaFromYaml(tmp, siteSlug)!;
      assert.ok(meta.navigation.some((n) => n.page === "about" && n.title === "About"));

      const dup = createSitePageOnDisk(tmp, siteSlug, {
        title: "About 2",
        slug: "about",
        addToNavigation: false,
      });
      assert.equal(dup.ok, false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects duplicate navigation when addToNavigation", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "site-crud-"));
    try {
      const siteSlug = "test-site";
      seedMinimalSite(tmp, siteSlug, true);

      const r = createSitePageOnDisk(tmp, siteSlug, {
        title: "About dup",
        slug: "about",
        addToNavigation: true,
      });
      assert.equal(r.ok, false);
      assert.match(r.error, /already includes page/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("deletes page file and nav entry; blocks index", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "site-crud-"));
    try {
      const siteSlug = "test-site";
      seedMinimalSite(tmp, siteSlug, true);
      fs.writeFileSync(
        path.join(tmp, "content", "sites", siteSlug, "pages", "about.mdx"),
        "# About\n",
        "utf8"
      );

      let r = deleteSitePageOnDisk(tmp, siteSlug, "index");
      assert.equal(r.ok, false);

      r = deleteSitePageOnDisk(tmp, siteSlug, "about");
      assert.equal(r.ok, true);
      assert.ok(!fs.existsSync(path.join(tmp, "content", "sites", siteSlug, "pages", "about.mdx")));
      const meta = tryReadSiteMetaFromYaml(tmp, siteSlug)!;
      assert.ok(!meta.navigation.some((n) => n.page === "about"));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("site.yaml rewrites keep visibility settings (#73)", () => {
  it("create and delete keep draft, opensAt, sharedWith and pages; delete drops only that page's settings", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "site-crud-"));
    try {
      const siteSlug = "test-site";
      const root = path.join(tmp, "content", "sites", siteSlug);
      fs.mkdirSync(path.join(root, "pages"), { recursive: true });
      for (const p of ["index", "about", "secret"]) fs.writeFileSync(path.join(root, "pages", `${p}.mdx`), "# P\n", "utf8");
      fs.writeFileSync(
        path.join(root, "site.yaml"),
        yaml.stringify({
          title: "T",
          visibility: "private",
          draft: true,
          opensAt: "2027-03-01",
          sharedWith: ["a@x.com"],
          navigation: [{ title: "Home", page: "index" }],
          pages: { about: { draft: true }, secret: { sharedWith: ["b@x.com"], opensAt: "2027-04-01" } },
        }),
        "utf8"
      );

      let r = createSitePageOnDisk(tmp, siteSlug, { title: "New", slug: "new-page", addToNavigation: true });
      assert.equal(r.ok, true);
      let meta = tryReadSiteMetaFromYaml(tmp, siteSlug)!;
      assert.equal(meta.draft, true);
      assert.equal(meta.opensAt, "2027-03-01");
      assert.deepEqual(meta.sharedWith, ["a@x.com"]);
      assert.deepEqual(meta.pages, { about: { draft: true }, "new-page": { draft: true }, secret: { sharedWith: ["b@x.com"], opensAt: "2027-04-01" } });

      r = deleteSitePageOnDisk(tmp, siteSlug, "about");
      assert.equal(r.ok, true);
      meta = tryReadSiteMetaFromYaml(tmp, siteSlug)!;
      assert.deepEqual(meta.pages, { "new-page": { draft: true }, secret: { sharedWith: ["b@x.com"], opensAt: "2027-04-01" } });
      assert.equal(meta.draft, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("create keeps who may read (access), the language, the messenger link and preview pictures", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "site-crud-"));
    try {
      const siteSlug = "test-site";
      const root = path.join(tmp, "content", "sites", siteSlug);
      fs.mkdirSync(path.join(root, "pages"), { recursive: true });
      for (const p of ["index", "club"]) fs.writeFileSync(path.join(root, "pages", `${p}.mdx`), "# P\n", "utf8");
      fs.writeFileSync(
        path.join(root, "site.yaml"),
        yaml.stringify({
          title: "T",
          visibility: "public",
          access: "members",
          language: "ru",
          navigation: [{ title: "Home", page: "index" }],
          messenger: "m.me/SomePage",
          pages: { club: { access: ["group:alumni", "group:vip"], language: "en", image: "previews/club.png" }, index: { access: "public" } },
        }),
        "utf8"
      );
      fs.mkdirSync(path.join(root, "assets", "previews"), { recursive: true });
      fs.writeFileSync(path.join(root, "assets", "previews", "club.png"), "");
      assert.equal(createSitePageOnDisk(tmp, siteSlug, { title: "New", slug: "new-page", addToNavigation: false }).ok, true);
      const meta = tryReadSiteMetaFromYaml(tmp, siteSlug)!;
      assert.deepEqual(meta.access, { kind: "members" });
      assert.equal(meta.language, "ru");
      assert.equal(meta.messenger, "https://m.me/SomePage");
      assert.deepEqual(meta.pages?.club, { access: { kind: "groups", groups: ["alumni", "vip"] }, language: "en", image: "previews/club.png" });
      assert.deepEqual(meta.pages?.index, { access: { kind: "public" } });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

/** A site.yaml with every setting there is, and comments. */
const FULL_SITE_YAML = `# Notes for the team: keep this order.
title: "Full site" # shown in the header

visibility: private
draft: true
opensAt: 2027-03-01
sharedWith: [ a@example.com ]
access: [ group:alumni, group:vip ]
language: ru
messenger: m.me/SomePage
navigation:
  - title: Home
    page: index
  # the library
  - { title: Articles, page: articles }
  - { title: Fees, page: fees } # menu entry of fees
articleNavigation:
  index: articles
  pages: [ fees, bonds ]
  shareInputs: [ fees, bonds ]
# Old links people still have
redirects:
  old-fees: other-site/fees
mount: parent/ru
mountPages:
  home: index
  index: course
mountTranslations: [ ru-bonds ]
pages:
  # not ready yet
  fees:
    draft: true
  # for reviewers
  bonds:
    visibility: private
    draft: true
    opensAt: 2027-04-01
    sharedWith: [ b@example.com ]
    access: members
    language: en
    image: previews/bonds.png # 1200x630
    date: 2026-05-01 # first on Medium
    updated: 2026-06-02
    canonical: https://example.com/bonds
    topics: [ rates ] # a field that SiteMeta doesn't have
    originals: [ https://example.com/bonds, https://example.org/old-bonds ]

# the end
`;

/** `Required`: a setting added to SiteMeta later must be added here and to the text above. */
const FULL_BONDS: Required<SitePageSettings> = {
  visibility: "private",
  draft: true,
  opensAt: "2027-04-01",
  sharedWith: ["b@example.com"],
  access: { kind: "members" },
  language: "en",
  image: "previews/bonds.png",
  date: "2026-05-01",
  updated: "2026-06-02",
  canonical: "https://example.com/bonds",
  originals: ["https://example.com/bonds", "https://example.org/old-bonds"],
};
const FULL_SITE: Required<SiteMeta> = {
  title: "Full site",
  visibility: "private",
  draft: true,
  opensAt: "2027-03-01",
  sharedWith: ["a@example.com"],
  access: { kind: "groups", groups: ["alumni", "vip"] },
  language: "ru",
  messenger: "https://m.me/SomePage",
  navigation: [
    { title: "Home", page: "index" },
    { title: "Articles", page: "articles" },
    { title: "Fees", page: "fees" },
  ],
  articleNavigation: { index: "articles", pages: ["fees", "bonds"], shareInputs: ["fees", "bonds"] },
  redirects: { "old-fees": "other-site/fees" },
  mount: "parent/ru",
  mountPages: { home: "index", index: "course" },
  mountTranslations: ["ru-bonds"],
  pages: { fees: { draft: true }, bonds: FULL_BONDS },
};

/** Runs `fn` with `put` writing files of a customer's own content folder, which is the current one. */
function withContent(fn: (dir: string, put: (file: string, body: string) => void) => void) {
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-crud-"));
  const put = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), body);
  };
  try {
    process.chdir(dir);
    put("config/sources.yaml", "customers:\n  - id: demo\n    sources: [{self: true}]\n");
    fn(dir, put);
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("site.yaml edits change only what they must (#330)", () => {
  const file = "content/sites/full/site.yaml";
  const read = () => fs.readFileSync(file, "utf8");
  const page = (slug: string) => `content/sites/full/pages/${slug}.mdx`;
  const seed = (put: (file: string, body: string) => void, text = FULL_SITE_YAML) => {
    put(file, text);
    for (const p of ["index", "home", "articles", "fees", "bonds", "ru-bonds"]) put(page(p), "# Page\n");
  };

  it("the sample has every setting", () => {
    assert.deepEqual(validateSiteContent(yaml.parse(FULL_SITE_YAML)), FULL_SITE);
  });

  /** The new page is hidden: its settings follow the last page's. */
  const withHiddenPage = (text: string, page: string) => text.replace("  originals: [ https://example.com/bonds, https://example.org/old-bonds ]\n", (l) => `${l}  ${page}:\n    draft: true\n`);

  it("create adds one menu line and the page's settings, and nothing else", () => {
    withContent((dir, put) => {
      seed(put);
      assert.deepEqual(createSitePageOnDisk(dir, "full", { title: "Taxes: a start", slug: "taxes", addToNavigation: true }), { ok: true });
      const line = "  - { title: Fees, page: fees } # menu entry of fees\n";
      assert.equal(read(), withHiddenPage(FULL_SITE_YAML, "taxes").replace(line, `${line}  - { title: "Taxes: a start", page: taxes }\n`));
      assert.deepEqual(tryReadSiteMetaFromYaml(dir, "full"), {
        ...FULL_SITE,
        navigation: [...FULL_SITE.navigation, { title: "Taxes: a start", page: "taxes" }],
        pages: { ...FULL_SITE.pages, taxes: { draft: true } },
      });
    });
  });

  it("create without a menu entry adds only the page's settings", () => {
    withContent((dir, put) => {
      seed(put);
      assert.deepEqual(createSitePageOnDisk(dir, "full", { title: "Taxes", slug: "taxes", addToNavigation: false }), { ok: true });
      assert.equal(read(), withHiddenPage(FULL_SITE_YAML, "taxes"));
    });
  });

  it("delete drops the page's menu entry, settings and article entries, and nothing else", () => {
    withContent((dir, put) => {
      seed(put);
      assert.deepEqual(deleteSitePageOnDisk(dir, "full", "fees"), { ok: true });
      assert.equal(fs.existsSync(page("fees")), false);
      assert.equal(
        read(),
        FULL_SITE_YAML.replace("  - { title: Fees, page: fees } # menu entry of fees\n", "")
          .replace("  pages: [ fees, bonds ]", "  pages: [ bonds ]")
          .replace("  shareInputs: [ fees, bonds ]", "  shareInputs: [ bonds ]")
          .replace("  fees:\n    draft: true\n", "")
      );
      assert.deepEqual(tryReadSiteMetaFromYaml(dir, "full"), {
        ...FULL_SITE,
        navigation: FULL_SITE.navigation.slice(0, 2),
        articleNavigation: { index: "articles", pages: ["bonds"], shareInputs: ["bonds"] },
        pages: { bonds: FULL_BONDS },
      });
    });
  });

  it("the last menu entry and the last page settings can go too", () => {
    withContent((dir, put) => {
      seed(put, "title: T\nnavigation:\n- title: Fees\n  page: fees\npages:\n  fees:\n    draft: true\n");
      assert.deepEqual(deleteSitePageOnDisk(dir, "full", "fees"), { ok: true });
      assert.deepEqual(tryReadSiteMetaFromYaml(dir, "full"), { title: "T", navigation: [], pages: {} });
      assert.deepEqual(createSitePageOnDisk(dir, "full", { title: "New", slug: "new", addToNavigation: true }), { ok: true });
      assert.deepEqual(tryReadSiteMetaFromYaml(dir, "full"), { title: "T", navigation: [{ title: "New", page: "new" }], pages: { new: { draft: true } } });
    });
  });

  it("a file it can't edit faithfully is left as it is, with its page", () => {
    withContent((dir, put) => {
      // The menu is an alias of another list (`topics` may hold anything), so there is no list of its own to change.
      const text = "pages:\n  index:\n    topics: &menu\n      - { title: Fees, page: fees }\ntitle: T\nnavigation: *menu\n";
      seed(put, text);
      for (const r of [
        deleteSitePageOnDisk(dir, "full", "fees"),
        createSitePageOnDisk(dir, "full", { title: "New", slug: "new", addToNavigation: true }),
      ]) {
        assert.equal(r.ok, false);
        assert.match(r.error, /Edit it by hand/);
      }
      assert.equal(read(), text);
      assert.equal(fs.existsSync(page("fees")), true);
      assert.equal(fs.existsSync(page("new")), false);
    });
  });

  it("a list shared with a field that SiteMeta doesn't have is left as it is too", () => {
    withContent((dir, put) => {
      // Editing the menu, the library or the page settings would also change what the alias stands for.
      const menu = "title: T\nnavigation: &menu\n  - { title: Fees, page: fees }\npages:\n  index: { topics: *menu }\n";
      const articles = "title: T\nnavigation: [{ title: Home, page: index }]\narticleNavigation:\n  index: index\n  pages: &all [ fees, bonds ]\npages:\n  index: { topics: *all }\n";
      for (const text of [menu, articles]) {
        seed(put, text);
        const r = deleteSitePageOnDisk(dir, "full", "fees");
        assert.equal(r.ok, false);
        assert.match(r.error, /Edit it by hand/);
        assert.equal(read(), text);
        assert.equal(fs.existsSync(page("fees")), true);
      }
      seed(put, menu);
      assert.equal(createSitePageOnDisk(dir, "full", { title: "New", slug: "new", addToNavigation: true }).ok, false);
      assert.equal(read(), menu);
      assert.equal(fs.existsSync(page("new")), false);
      // An alias elsewhere is no obstacle.
      const elsewhere = "title: T\nnavigation:\n  - { title: Fees, page: fees }\npages:\n  index: { topics: &t [ rates ] }\n  bonds: { topics: *t }\n";
      seed(put, elsewhere);
      assert.deepEqual(deleteSitePageOnDisk(dir, "full", "fees"), { ok: true });
      assert.equal(read(), "title: T\nnavigation: []\npages:\n  index: { topics: &t [ rates ] }\n  bonds: { topics: *t }\n");
    });
  });

  it("line endings stay as they are", () => {
    withContent((dir, put) => {
      const crlf = (s: string) => s.replace(/\n/g, "\r\n");
      seed(put, crlf(FULL_SITE_YAML));
      assert.deepEqual(createSitePageOnDisk(dir, "full", { title: "Taxes", slug: "taxes", addToNavigation: true }), { ok: true });
      const line = "  - { title: Fees, page: fees } # menu entry of fees\n";
      assert.equal(read(), crlf(withHiddenPage(FULL_SITE_YAML, "taxes").replace(line, `${line}  - { title: Taxes, page: taxes }\n`)));
    });
  });

  it("comments of a deleted entry go with it; one above the first entry stays", () => {
    withContent((dir, put) => {
      seed(put, "title: T\nnavigation:\n  # the menu\n  - { title: Fees, page: fees } # fees\n  # the library\n  - { title: Articles, page: articles }\n");
      assert.deepEqual(deleteSitePageOnDisk(dir, "full", "articles"), { ok: true });
      assert.equal(read(), "title: T\nnavigation:\n  # the menu\n  - { title: Fees, page: fees } # fees\n");
      assert.deepEqual(createSitePageOnDisk(dir, "full", { title: "Taxes", slug: "taxes", addToNavigation: true }), { ok: true });
      assert.deepEqual(deleteSitePageOnDisk(dir, "full", "fees"), { ok: true });
      assert.equal(read(), "title: T\nnavigation:\n  # the menu\n  - { title: Taxes, page: taxes }\npages:\n  taxes:\n    draft: true\n");
    });
  });

  it("hide and open change one setting; a page left without settings follows its site", () => {
    withContent((dir, put) => {
      seed(put);
      assert.deepEqual(hideSitePageOnDisk(dir, "full", "fees", false), { ok: true });
      assert.equal(read(), FULL_SITE_YAML.replace("  fees:\n    draft: true\n", ""));
      assert.deepEqual(hideSitePageOnDisk(dir, "full", "bonds", false), { ok: true });
      const { draft: _hidden, ...open } = FULL_BONDS;
      assert.deepEqual(tryReadSiteMetaFromYaml(dir, "full"), { ...FULL_SITE, pages: { bonds: open } });
      assert.deepEqual(hideSitePageOnDisk(dir, "full", "bonds", true), { ok: true });
      assert.deepEqual(hideSitePageOnDisk(dir, "full", "fees", true), { ok: true });
      assert.deepEqual(tryReadSiteMetaFromYaml(dir, "full"), FULL_SITE);

      for (const [page, hidden, why] of [
        ["fees", true, /already hidden/],
        ["articles", false, /is not hidden/],
        ["index", true, /home page/],
        ["home", true, /home page/],
        ["articles", true, /can't be hidden: it is the article library/],
        ["ru-bonds", true, /can't be hidden: it is paired/],
        ["gone", true, /not found/],
        ["../../full/pages/fees", true, /Invalid page slug/],
      ] as const) {
        const r = hideSitePageOnDisk(dir, "full", page, hidden);
        assert.equal(r.ok, false, page);
        assert.match(r.error, why);
      }
    });
  });

  it("a page hidden by draft: false written out, or named by a number, works too", () => {
    withContent((dir, put) => {
      seed(put, "title: T\nnavigation: []\npages: { fees: { draft: false }, 2026: { language: ru } }\n");
      put(page("2026"), "# P\n");
      assert.deepEqual(hideSitePageOnDisk(dir, "full", "fees", true), { ok: true });
      assert.deepEqual(hideSitePageOnDisk(dir, "full", "2026", true), { ok: true });
      assert.equal(read(), "title: T\nnavigation: []\npages: { fees: { draft: true }, 2026: { language: ru, draft: true } }\n");
    });
  });

  it("two creates of the same page at once: the second finds the file and changes nothing", () => {
    withContent((dir, put) => {
      seed(put);
      const plans = [1, 2].map((n) => planCreateSitePage(dir, "full", { title: `New ${n}`, slug: "new", addToNavigation: true }));
      assert.deepEqual(onDisk(dir, "full", plans[0]!), { ok: true });
      const after = read();
      const second = onDisk(dir, "full", plans[1]!);
      assert.equal(second.ok, false);
      assert.match(second.error, /changed meanwhile/);
      assert.equal(read(), after);
      assert.equal(fs.readFileSync(page("new"), "utf8"), "# New 1\n\n");
    });
  });

  it("hide and delete of a page planned from the same files: the second changes nothing", () => {
    withContent((dir, put) => {
      for (const order of [["hide", "delete"], ["delete", "hide"]]) {
        seed(put, "title: T\nnavigation: []\n");
        const plans = { hide: planHideSitePage(dir, "full", "fees", true), delete: planDeleteSitePage(dir, "full", "fees") };
        const [first, second] = order.map((what) => onDisk(dir, "full", plans[what as keyof typeof plans]));
        assert.deepEqual(first, { ok: true });
        assert.match(second!.ok ? "" : second!.error, /changed meanwhile/);
        assert.equal(fs.existsSync(page("fees")), order[0] === "hide");
        assert.equal(Boolean(tryReadSiteMetaFromYaml(dir, "full")!.pages?.fees), order[0] === "hide");
      }
    });
  });

  it("a delete that fails gives the page its settings back", (t) => {
    withContent((dir, put) => {
      seed(put);
      t.mock.method(fs, "unlinkSync", () => {
        throw new Error("EACCES");
      });
      assert.deepEqual(deleteSitePageOnDisk(dir, "full", "fees"), { ok: false, error: "EACCES" });
      t.mock.restoreAll();
      assert.equal(read(), FULL_SITE_YAML);
      assert.equal(fs.existsSync(page("fees")), true);
    });
  });
});

describe("a page something else depends on is not deleted, nor its address reused (#330)", () => {
  it("refuses with what to change first, and writes nothing", () => {
    withContent((dir, put) => {
      const main =
        "title: Main\nvisibility: public\nnavigation: [{ title: Articles, page: articles }]\n" +
        "articleNavigation: { index: articles, pages: [free] }\nredirects: { old: main/moved }\n";
      const ru = "title: Ru\nvisibility: public\nnavigation: []\nmount: main/ru\nmountPages: { index: course, start: index, ru-pair: pair }\nmountTranslations: [ru-pair]\n";
      put("content/sites/main/site.yaml", main);
      for (const p of ["index", "articles", "free", "moved", "linked", "pair", "sale"]) put(`content/sites/main/pages/${p}.mdx`, "# P\n");
      put("content/sites/ru/site.yaml", ru);
      for (const p of ["index", "start", "ru-pair", "other"]) put(`content/sites/ru/pages/${p}.mdx`, "# P\n");
      put("content/sites/third/site.yaml", "title: Third\nnavigation: []\nredirects: { gone: main/linked }\n");
      put("content/sites/third/pages/index.mdx", "# P\n");
      put("content/sites/broken/site.yaml", "title: [\n");
      put("content/offerings/course-a/offering.yaml", "title: A\nformat: course\nmodules: [{ slug: m, title: M, lessons: [{ slug: l, title: L }] }]\nsalesPage: { site: main, page: sale }\n");

      for (const [site, slug, why] of [
        ["main", "index", /home page/],
        ["main", "articles", /article library/],
        ["main", "moved", /"main\/old" redirects to it/],
        ["main", "linked", /"third\/gone" redirects to it/],
        ["main", "pair", /site "ru" has its translation/],
        ["main", "sale", /sales page of course "course-a"/],
        ["ru", "start", /mountPages/],
        ["ru", "ru-pair", /mountPages/],
      ] as const) {
        const r = deleteSitePageOnDisk(dir, site, slug);
        assert.equal(r.ok, false, `${site}/${slug}`);
        assert.match(r.error, why);
        assert.equal(fs.existsSync(`content/sites/${site}/pages/${slug}.mdx`), true);
      }
      for (const [site, slug, why] of [
        ["main", "old", /redirects to another page/],
        ["main", "ru", /site "ru" is published at this address/],
        ["ru", "course", /already has this public address/],
        ["ru", "opengraph-image", /reserved/],
        ["main", "opengraph-image", /reserved/],
      ] as const) {
        const r = createSitePageOnDisk(dir, site, { title: "New", slug, addToNavigation: true });
        assert.equal(r.ok, false, `${site}/${slug}`);
        assert.match(r.error, why);
        assert.equal(fs.existsSync(`content/sites/${site}/pages/${slug}.mdx`), false);
      }
      assert.equal(fs.readFileSync("content/sites/main/site.yaml", "utf8"), main);
      assert.equal(fs.readFileSync("content/sites/ru/site.yaml", "utf8"), ru);

      assert.deepEqual(deleteSitePageOnDisk(dir, "main", "free"), { ok: true });
      assert.deepEqual(deleteSitePageOnDisk(dir, "ru", "other"), { ok: true });
    });
  });
});

describe("sitePageFilesystemMutationBlockedReason", () => {
  it("matches local publish policy on Vercel", async () => {
    await withEnv({ VERCEL: "1" }, () => {
      assert.equal(sitePageFilesystemMutationBlockedReason(), LOCAL_PUBLISH_BLOCKED_ON_VERCEL_MESSAGE);
      assert.equal(sitePageFilesystemMutationBlockedReason(), localPublishDisabledReason());
    });
  });

  it("is null off Vercel", async () => {
    await withEnv({ VERCEL: undefined }, () => {
      assert.equal(sitePageFilesystemMutationBlockedReason(), null);
    });
  });
});

describe("canAdminMutateSiteFromConfig", () => {
  const editorSite: AdminAssignment = { role: "editor", scope: { type: "site", slug: "demo" } };
  const viewerSite: AdminAssignment = { role: "viewer", scope: { type: "site", slug: "demo" } };
  const editorOffering: AdminAssignment = {
    role: "editor",
    scope: { type: "offering", slug: "some-offering" },
  };
  const editorPlatform: AdminAssignment = { role: "editor", scope: { type: "platform" } };
  const viewerPlatform: AdminAssignment = { role: "viewer", scope: { type: "platform" } };

  it("resource-specific: editor on site can mutate; viewer on site cannot", () => {
    const cfg = validateAdminsContent({
      admins: [{ email: "e@example.com", assignments: [editorSite] }],
    });
    assert.equal(canAdminMutateSiteFromConfig(cfg, "e@example.com", "demo"), true);

    const cfgV = validateAdminsContent({
      admins: [{ email: "v@example.com", assignments: [viewerSite] }],
    });
    assert.equal(canAdminMutateSiteFromConfig(cfgV, "v@example.com", "demo"), false);
  });

  it("offering editor does not mutate site", () => {
    const cfg = validateAdminsContent({
      admins: [{ email: "o@example.com", assignments: [editorOffering] }],
    });
    assert.equal(canAdminMutateSiteFromConfig(cfg, "o@example.com", "demo"), false);
  });

  it("platform editor mutates; platform viewer does not", () => {
    const cfgE = validateAdminsContent({
      admins: [{ email: "p@example.com", assignments: [editorPlatform] }],
    });
    assert.equal(canAdminMutateSiteFromConfig(cfgE, "p@example.com", "any-site"), true);

    const cfgV = validateAdminsContent({
      admins: [{ email: "q@example.com", assignments: [viewerPlatform] }],
    });
    assert.equal(canAdminMutateSiteFromConfig(cfgV, "q@example.com", "any-site"), false);
  });
});

describe("assignmentGrantsSiteSlug", () => {
  it("matches site grant semantics", () => {
    const a: AdminAssignment = { role: "viewer", scope: { type: "site", slug: "x" } };
    assert.equal(assignmentGrantsSiteSlug(a, "x"), true);
    assert.equal(assignmentGrantsSiteSlug(a, "y"), false);
  });
});

describe("optional topic metadata (#380)", () => {
  it("preserves topic-only settings through hide/open and removes them with a deleted declared article", () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "admin-site-topics-")));
    try {
      seedMinimalSite(root, "blog", false);
      const dir = path.join(root, "content/sites/blog");
      const file = path.join(dir, "site.yaml");
      fs.writeFileSync(file, yaml.stringify({
        title: "Test site", visibility: "public", navigation: [{ title: "Home", page: "index" }],
        articleNavigation: { index: "index", pages: ["article"] },
        pages: { article: { topics: ["t-a"] } },
      }));
      fs.writeFileSync(path.join(dir, "pages/article.mdx"), "# Article");
      assert.equal(hideSitePageOnDisk(root, "blog", "article", true).ok, true);
      assert.deepEqual(yaml.parse(fs.readFileSync(file, "utf8")).pages.article, { topics: ["t-a"], draft: true });
      assert.equal(hideSitePageOnDisk(root, "blog", "article", false).ok, true);
      assert.deepEqual(yaml.parse(fs.readFileSync(file, "utf8")).pages.article, { topics: ["t-a"] });
      assert.equal(tryReadSiteMetaFromYaml(root, "blog")?.pages?.article, undefined);
      assert.equal(deleteSitePageOnDisk(root, "blog", "article").ok, true);
      const raw = yaml.parse(fs.readFileSync(file, "utf8"));
      assert.deepEqual(raw.articleNavigation.pages, []);
      assert.equal(raw.pages.article, undefined);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
