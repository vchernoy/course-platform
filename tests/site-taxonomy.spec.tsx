import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { compileSitePageMdx } from "../lib/mdx-site-compile";
import { checkContent } from "../lib/content-check";
import { salesPageProblem, checkCustomerConfig } from "../lib/config-check";
import { loadOffering } from "../lib/offerings";
import { referralLinkHref, salesPageClickCounts } from "../lib/referral-sales-page";
import { loadSitePageForViewer } from "../lib/site-page-load";
import { loadSite, listSiteSlugs, loadSitePageSource } from "../lib/sites";
import { emailHasOfferingAccess } from "../lib/students";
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
