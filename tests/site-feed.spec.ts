import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubEnv("SITE_URL", "https://example.org/");
  vi.stubEnv("CP_SITE_MOUNTS", JSON.stringify({
    "/s/russian/home": "/s/blog/ru",
    "/s/russian/ru-fees": "/s/blog/ru/fees",
  }));
  vi.stubEnv("CP_SITE_TRANSLATIONS", JSON.stringify(Object.fromEntries(
    ["/s/blog/fees", "/s/blog/ru/fees"].map((p) => [p, { en: "/s/blog/fees", ru: "/s/blog/ru/fees" }])
  )));
});

import { sitePageMetadata } from "@/components/site/site-routes";
import { SIGNED_OUT_SITE_VIEWER } from "@/lib/site-access";
import { siteFeedXml, xmlText } from "@/lib/site-feed";
import * as route from "../app/s/[siteSlug]/feed.xml/route";

/** Sites in a temp project (config/sources.yaml with one folder source), read by the real loaders. */
let project: string;
const NOW = Date.parse("2026-12-01T00:00:00Z");

function put(rel: string, body: string) {
  const file = path.join(project, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, "utf8");
}
function site(slug: string, yaml: string, pages: Record<string, string>) {
  put(`repo/content/sites/${slug}/site.yaml`, yaml);
  for (const [page, body] of Object.entries(pages)) put(`repo/content/sites/${slug}/pages/${page}.mdx`, body);
}
const article = (name: string) => `# ${name}\n\nAbout ${name}.\n`;
const slugsIn = (xml: string | null) => [...xml!.matchAll(/<guid isPermaLink="true">[^<]*\/([^/<]+)<\/guid>/g)].map((m) => m[1]);

const HEAD = "title: Blog\nvisibility: public\nnavigation:\n  - { title: Articles, page: articles }\n";

beforeEach(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "site-feed-")));
  vi.spyOn(process, "cwd").mockReturnValue(project);
  put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: repo\n");
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(project, { recursive: true, force: true });
});
afterAll(() => vi.unstubAllEnvs());

it("lists dated public articles, newest first, with absolute links and escaped text", () => {
  site("blog", `title: Fees & "Funds"
visibility: public
navigation:
  - { title: Articles, page: articles }
articleNavigation: { index: articles, pages: [fees, bonds, undated] }
pages:
  fees: { date: 2026-05-01, updated: 2026-06-01 }
  bonds: { date: 2026-05-02 }
`, {
    index: "Welcome.\n",
    articles: "# Articles\n",
    fees: "# Fees < 1% & <costs>\n\nWhy \"cheap\" ]]> matters & more 📈.\n",
    bonds: "# Bonds\n\n![x](../assets/x.png)\n",
    undated: article("Undated"),
  });
  expect(siteFeedXml("blog", NOW)).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Fees &amp; &quot;Funds&quot;</title>
    <link>https://example.org/s/blog</link>
    <description>Fees &amp; &quot;Funds&quot;</description>
    <language>en</language>
    <atom:link href="https://example.org/s/blog/feed.xml" rel="self" type="application/rss+xml"/>
    <item>
      <title>Bonds</title>
      <link>https://example.org/s/blog/bonds</link>
      <guid isPermaLink="true">https://example.org/s/blog/bonds</guid>
      <pubDate>Sat, 02 May 2026 12:00:00 GMT</pubDate>
    </item>
    <item>
      <title>Fees &lt; 1% &amp; &lt;costs&gt;</title>
      <link>https://example.org/s/blog/fees</link>
      <guid isPermaLink="true">https://example.org/s/blog/fees</guid>
      <pubDate>Fri, 01 May 2026 12:00:00 GMT</pubDate>
      <description>Why &quot;cheap&quot; ]]&gt; matters &amp; more 📈.</description>
    </item>
  </channel>
</rss>
`);
});

it("drops characters XML doesn't allow", () => {
  expect(xmlText("a\u0000b\u000Bc\uFFFEd\uD83De\tf\n📈")).toBe("abcde\tf\n📈");
});

it("leaves out every page a signed-out reader can't find or read", () => {
  const settings = {
    open: "", draft: "draft: true, ", later: 'opensAt: "2027-01-01", ', unlisted: "visibility: unlisted, ", private: "visibility: private, ",
    members: "access: members, ", group: "access: group:alumni, ", early: 'opensAt: "2026-11-30", ',
  };
  const pages = Object.keys(settings);
  site("blog", `${HEAD}articleNavigation: { index: articles, pages: [${pages.join(", ")}] }\npages:\n`
    + "  loose: { date: 2026-05-01 }\n" // not one of the site's articles
    + Object.entries(settings).map(([page, s]) => `  ${page}: { ${s}date: 2026-05-01 }\n`).join(""),
  { index: "Welcome.\n", articles: "# Articles\n", loose: article("Loose"), ...Object.fromEntries(pages.map((p) => [p, article(p)])) });
  const xml = siteFeedXml("blog", NOW);
  // Published on the same day: in the order of articleNavigation.pages.
  expect(slugsIn(xml)).toEqual(["open", "early"]);
  for (const hidden of ["draft", "later", "unlisted", "private", "members", "group", "loose"]) expect(xml).not.toContain(`About ${hidden}`);
});

it("answers with RSS and the pages' cache time; 404 unless anyone may find the site", async () => {
  const pages = { index: "Welcome.\n", articles: "# Articles\n", fees: article("Fees") };
  const rest = "navigation:\n  - { title: Articles, page: articles }\narticleNavigation: { index: articles, pages: [fees] }\npages:\n  fees: { date: 2026-05-01 }\n";
  site("open", `title: Open\nvisibility: public\n${rest}`, pages);
  site("empty", HEAD, pages);
  for (const [slug, line] of Object.entries({
    unlisted: "visibility: unlisted", private: "visibility: private", unset: "language: en",
    draft: "visibility: public\ndraft: true", later: 'visibility: public\nopensAt: "2999-01-01"', members: "visibility: public\naccess: members",
  })) site(slug, `title: Hidden\n${line}\n${rest}`, pages);
  site("broken", "title: Hidden\nvisibility: public\n", pages);

  expect(route.revalidate).toBe(600);
  expect(route.dynamic).toBe("error");
  expect(await route.generateStaticParams()).toEqual([]);
  const get = (siteSlug: string) => route.GET(new Request("https://example.org/"), { params: Promise.resolve({ siteSlug }) });
  const ok = await get("open");
  expect(ok.status).toBe(200);
  expect(ok.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
  expect(slugsIn(await ok.text())).toEqual(["fees"]);
  // A public site without dated articles has a valid feed with nothing in it.
  const empty = await get("empty");
  expect(empty.status).toBe(200);
  expect(await empty.text()).not.toContain("<item>");
  for (const slug of ["unlisted", "private", "unset", "draft", "later", "members", "broken", "missing", "../open", "Open"]) {
    const res = await get(slug);
    expect(res.status, slug).toBe(404);
    expect(await res.text(), slug).toBe("Not found");
  }
});

/** The English blog and its mounted Russian section, with `fees` paired. */
function bilingual(feesEn: string, feesRu: string) {
  site("blog", `${HEAD}articleNavigation: { index: articles, pages: [fees] }\npages:\n  articles: {}\n  members: { access: members }\n  fees: { ${feesEn} }\n`,
    { index: "Welcome.\n", articles: "# Articles\n", members: article("Members"), fees: article("Fees") });
  site("russian", `title: Блог\nvisibility: public\nlanguage: ru\nmount: blog/ru\nmountPages: { home: index, ru-fees: fees }\nnavigation:\n  - { title: Статьи, page: articles }\narticleNavigation: { index: articles, pages: [ru-fees] }\npages:\n  ru-fees: { ${feesRu} }\n`,
    { index: "Курс.\n", home: "Привет.\n", articles: "# Статьи\n", "ru-fees": "# Комиссии\n\nО комиссиях.\n" });
}
const metadata = (slug: string, page: string) => sitePageMetadata(slug, page, SIGNED_OUT_SITE_VIEWER);
const feedLink = (url: string, title: string) => ({ "application/rss+xml": [{ url, title }] });

it("uses a mounted site's public addresses", async () => {
  bilingual("", "date: 2026-05-01");
  const xml = siteFeedXml("russian", NOW)!;
  expect(xml).toContain("<link>https://example.org/s/blog/ru</link>");
  expect(xml).toContain('<atom:link href="https://example.org/s/blog/ru/feed.xml"');
  expect(xml).toContain("<link>https://example.org/s/blog/ru/fees</link>");
  expect(xml).toContain("<language>ru</language>");
  expect((await metadata("russian", "home")).alternates?.types).toEqual(feedLink("/s/blog/ru/feed.xml", "Блог"));
});

it("links the feed from the site's public pages only when it has articles", async () => {
  bilingual("date: 2026-05-01", "");
  for (const page of ["index", "articles", "fees"]) {
    expect((await metadata("blog", page)).alternates?.types, page).toEqual(feedLink("/s/blog/feed.xml", "Blog"));
  }
  expect((await metadata("blog", "members")).alternates).toBeUndefined();
  // Without any of the new fields, exactly the metadata there was.
  expect(await metadata("russian", "ru-fees")).toEqual({
    title: "Комиссии · Блог",
    description: "О комиссиях.",
    alternates: { canonical: "/s/blog/ru/fees", languages: { en: "/s/blog/fees", ru: "/s/blog/ru/fees" } },
    robots: undefined,
    openGraph: {
      url: "/s/blog/ru/fees", locale: "ru_RU", title: "Комиссии", description: "О комиссиях.", siteName: "Блог", type: "article",
      images: [expect.anything()],
    },
    twitter: { images: [expect.anything()] },
  });
});

it("doesn't link a feed that answers 404: the home page and the menu are held back", async () => {
  site("blog", `${HEAD}articleNavigation: { index: articles, pages: [fees] }\npages:\n  index: { visibility: unlisted }\n  articles: { visibility: unlisted }\n  fees: { date: 2026-05-01 }\n`,
    { index: "Welcome.\n", articles: "# Articles\n", fees: article("Fees") });
  expect(siteFeedXml("blog", NOW)).toBeNull();
  const { alternates } = await metadata("blog", "fees");
  expect(alternates?.canonical).toBe("/s/blog/fees");
  expect(alternates).not.toHaveProperty("types");
});

it("puts the dates in the page's metadata", async () => {
  bilingual("date: 2026-05-01, updated: 2026-06-02", "updated: 2026-06-02");
  expect((await metadata("blog", "fees")).openGraph).toMatchObject({ type: "article", publishedTime: "2026-05-01", modifiedTime: "2026-06-02" });
  const ru = (await metadata("russian", "ru-fees")).openGraph;
  expect(ru).toMatchObject({ modifiedTime: "2026-06-02" });
  expect(ru).not.toHaveProperty("publishedTime");
});

it("names the outside copy as canonical, without language pairs on either edition", async () => {
  bilingual("canonical: https://example.com/fees", "");
  const en = await metadata("blog", "fees");
  expect(en.alternates).toEqual({ canonical: "https://example.com/fees" });
  // Still readable and shareable here.
  expect(en.robots).toBeUndefined();
  expect(en.openGraph?.url).toBe("/s/blog/fees");
  expect((await metadata("russian", "ru-fees")).alternates).toEqual({ canonical: "/s/blog/ru/fees" });

  // The page's own public address isn't elsewhere.
  bilingual("canonical: https://example.org/s/blog/fees", "");
  expect((await metadata("blog", "fees")).alternates).toEqual({ canonical: "/s/blog/fees", languages: { en: "/s/blog/fees", ru: "/s/blog/ru/fees" } });
});
