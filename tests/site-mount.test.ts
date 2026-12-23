import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildSiteMounts } from "../lib/build-site-mounts";
import { siteMountRedirects, sitePageRedirects, unpublishedMountRedirects } from "../lib/site-redirect-manifest";
import { buildSiteRedirects } from "../lib/site-redirects";
import { parseSiteMount } from "../lib/site-mount";

test("mounts and page names accept safe segments only", () => {
  for (const mount of ["//evil", "a/..", "a/b/c", "a/index", "a/opengraph-image", "a/%2f", "a?q=b", 7]) {
    assert.throws(() => parseSiteMount({ mount }));
  }
  for (const mountPages of [null, [], { "../a": "b" }, { post: "opengraph-image" }, { post: "../bad" }]) {
    assert.throws(() => parseSiteMount({ mount: "a/b", mountPages }));
  }
});

test("mounted pages require a same-customer public host, unique URLs and public home", () => {
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mount-"));
  function put(file: string, body: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
  try {
    process.chdir(dir);
    put("config/sources.yaml", "customers:\n  - id: demo\n    sources: [{self: true}]\n  - id: other\n    sources: [{dir: other}]\n");
    const standard = "title: Site\nnavigation: []\nvisibility: public\npages: {hidden: {access: members}, draft: {draft: true}}\n";
    for (const s of ["content/sites/a", "content/sites/b", "other/content/sites/c"]) {
      put(s + "/site.yaml", standard);
      for (const p of ["index", "home", "post", "hidden", "draft"]) put(s + "/pages/" + p + ".mdx", "# Page");
    }
    const setMount = (settings: string) => put("content/sites/a/site.yaml", standard + settings);
    setMount("mount: b/ru\nmountPages: {index: course, home: index}");
    const { routes: mounts } = buildSiteMounts();
    assert.deepEqual(mounts, { "/s/a": "/s/b/ru/course", "/s/a/home": "/s/b/ru", "/s/a/post": "/s/b/ru/post" });
    const redirects = siteMountRedirects(mounts);
    assert.deepEqual(redirects.find(r => r.source === "/s/a/index"), { source: "/s/a/index", destination: "/s/b/ru/course", permanent: false });
    // One feed address: the section's, for whichever page is its home.
    assert.deepEqual(redirects.filter(r => r.source.endsWith("feed.xml")), [
      { source: "/s/a/feed.xml", destination: "/s/b/ru/feed.xml", permanent: false },
    ]);
    setMount("mount: b/ru\nlanguage: ru\nmountTranslations: [post]");
    const languages = buildSiteMounts().languages;
    assert.deepEqual(languages["/s/b/post"], { en: "/s/b/post", ru: "/s/b/ru/post" });
    assert.deepEqual(languages["/s/b/ru/post"], languages["/s/b/post"]);
    const skipped: string[] = [];
    const skip = (site: string, why: string) => skipped.push(`${site}: ${why}`);
    // None of these is published, and the build goes on.
    for (const [settings, why] of [
      ["mount: c/ru", /no site "c"/],
      ["mount: b/post", /page or a redirect named "post"/],
      ["mount: b/ru\nmountPages: {missing: foo}", /"missing", which doesn't exist/],
      ["mount: b/ru\nmountPages: {post: home}", /"home" is reserved or used by two pages/],
      ["mount: b/ru\nmountPages: {index: course}", /home page is missing or isn't open/],
      ["mount: b/ru\nmountPages: {index: course, hidden: index}", /home page is missing or isn't open/],
    ] as const) {
      setMount(settings);
      skipped.length = 0;
      const left = buildSiteMounts(undefined, skip);
      assert.deepEqual([left.routes, left.languages], [{}, {}], settings);
      assert.equal(skipped.length, 1, settings);
      assert.match(skipped[0]!, why);
      assert.equal(buildSiteMounts().routes["/s/a"], undefined, "without a listener too");
    }
    // A language pair that doesn't fit is left out alone.
    for (const settings of ["mount: b/ru\nmountTranslations: [post]", "mount: b/ru\nlanguage: ru\nmountTranslations: [draft]"]) {
      setMount(settings);
      skipped.length = 0;
      const left = buildSiteMounts(undefined, skip);
      assert.deepEqual([left.routes["/s/a/post"], left.languages, left.moved], ["/s/b/ru/post", {}, {}], settings);
      assert.equal(skipped.length, 1, settings);
      assert.match(skipped[0]!, /^a: mountTranslations: page "(post|draft)" isn't paired/);
    }

    // A mistake in the parent's own site.yaml: the build goes on without the section.
    skipped.length = 0;
    setMount("mount: b/ru\nmountPages: {index: course, home: index}\nlanguage: ru\nmountTranslations: [post]");
    put("content/sites/b/site.yaml", standard + "redirects: {old: 7}\n");
    const unpublished = buildSiteMounts(undefined, skip);
    assert.deepEqual(unpublished.routes, {});
    assert.deepEqual(unpublished.languages, {});
    // The section's addresses lead to the site's own; members' and draft pages aren't named.
    assert.deepEqual(unpublished.moved, { "/s/b/ru/course": "/s/a", "/s/b/ru": "/s/a/home", "/s/b/ru/post": "/s/a/post" });
    assert.deepEqual(unpublishedMountRedirects(unpublished.moved).sort((x, y) => x.source.localeCompare(y.source)), [
      { source: "/s/b/ru", destination: "/s/a/home", permanent: false },
      { source: "/s/b/ru/course", destination: "/s/a", permanent: false },
      { source: "/s/b/ru/feed.xml", destination: "/s/a/feed.xml", permanent: false },
      { source: "/s/b/ru/post", destination: "/s/a/post", permanent: false },
    ]);
    assert.equal(skipped.length, 1);
    assert.match(skipped[0]!, /^a: not published at \/s\/b\/ru, because site "b" can't be loaded: site\.yaml: redirects/);
    // Another customer's site, broken or whole: nothing is published there, and nothing is led away.
    put("other/content/sites/c/site.yaml", "title: 7\n");
    setMount("mount: c/ru");
    assert.deepEqual(buildSiteMounts(undefined, skip), { routes: {}, languages: {}, moved: {} });
    assert.equal(skipped.length, 2);
    assert.doesNotMatch(skipped[1]!, /loaded|title/);
    // Repaired: the section is back, and nothing leads away from it.
    put("content/sites/b/site.yaml", standard);
    setMount("mount: b/ru\nmountPages: {index: course, home: index}");
    assert.deepEqual(buildSiteMounts(undefined, skip).routes, mounts);
    assert.deepEqual(unpublishedMountRedirects(buildSiteMounts(undefined, skip).moved), []);
    assert.deepEqual(unpublishedMountRedirects(), []);
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A site "ru" mounted at /s/blog/ru, with `edit` made to it; what the build publishes and says. No
 * address of the result may lead to another one that is led away again.
 */
function mountsAfter(edit: (put: (file: string, body: string) => void, remove: (file: string) => void) => void, now?: number) {
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mount-edit-"));
  const put = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  try {
    process.chdir(dir);
    put("config/sources.yaml", "customers:\n  - id: demo\n    sources: [{self: true}]\n  - id: other\n    sources: [{dir: other}]\n");
    for (const site of ["blog", "ru"]) for (const page of ["index", "fees", "extra"]) put(`content/sites/${site}/pages/${page}.mdx`, "# Page");
    put("content/sites/blog/site.yaml", BLOG);
    put("content/sites/ru/site.yaml", RU);
    edit(put, (file) => fs.rmSync(file, { recursive: true }));
    const said: string[] = [];
    const mounts = buildSiteMounts(now, (site, why) => said.push(`${site}: ${why}`));
    const redirects = [...sitePageRedirects(buildSiteRedirects()), ...siteMountRedirects(mounts.routes), ...unpublishedMountRedirects(mounts.moved)];
    const sources = redirects.map((r) => r.source);
    assert.equal(new Set(sources).size, sources.length, "one answer for each address");
    for (const r of redirects) {
      assert.ok(!sources.includes(r.destination), `${r.source} → ${r.destination} is led away again`);
      assert.equal(r.permanent, false);
    }
    return { ...mounts, said };
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const BLOG = "title: Blog\nnavigation: []\nvisibility: public\n";
const RU = "title: Ru\nnavigation: []\nvisibility: public\nlanguage: ru\nmount: blog/ru\nmountTranslations: [fees]\n";
const PUBLISHED = { "/s/ru": "/s/blog/ru", "/s/ru/extra": "/s/blog/ru/extra", "/s/ru/fees": "/s/blog/ru/fees" };
const LED_BACK = Object.fromEntries(Object.entries(PUBLISHED).map(([own, section]) => [section, own]));

test("a parent that isn't public leaves the section out and keeps its links working", () => {
  assert.deepEqual(mountsAfter(() => {}).routes, PUBLISHED);
  for (const settings of ["draft: true", "opensAt: 2999-01-01T00:00-07:00", "access: members", "pages: {index: {draft: true}}", "pages: {index: {visibility: private}}", "pages: {index: {visibility: unlisted}}", "mount: ru/blog"]) {
    const { routes, languages, moved, said } = mountsAfter((put) => put("content/sites/blog/site.yaml", `${BLOG}${settings}\n`));
    assert.deepEqual([routes, languages], [{}, {}], settings);
    assert.equal(moved["/s/blog/ru"], "/s/ru", settings);
    assert.match(said.find((s) => s.startsWith("ru: "))!, /^ru: not published at \/s\/blog\/ru, because (the home page of )?site "blog" is/, settings);
  }
  const hidden = mountsAfter((put) => put("content/sites/blog/site.yaml", BLOG.replace("public", "private")));
  assert.deepEqual([hidden.routes, hidden.moved, hidden.said.length], [{}, LED_BACK, 1]);
});

test("a parent whose site.yaml is deleted is named, and its addresses lead back while they are the customer's", () => {
  const gone = mountsAfter((_, remove) => remove("content/sites/blog/site.yaml"));
  assert.deepEqual([gone.routes, gone.languages, gone.moved], [{}, {}, LED_BACK]);
  assert.deepEqual(gone.said, ['ru: not published at /s/blog/ru, because this customer has no site "blog" (content/sites/blog/site.yaml)']);
  // The folder is gone too, or is another customer's: nobody knows whose address it is.
  assert.deepEqual(mountsAfter((_, remove) => remove("content/sites/blog")).moved, {});
  const theirs = mountsAfter((put, remove) => {
    remove("content/sites/blog/site.yaml");
    put("other/content/sites/blog/pages/index.mdx", "# Page");
  });
  assert.deepEqual([theirs.routes, theirs.moved], [{}, {}]);
  const moved = mountsAfter((put, remove) => {
    remove("content/sites/blog");
    put("other/content/sites/blog/site.yaml", BLOG);
    put("other/content/sites/blog/pages/index.mdx", "# Page");
  });
  assert.deepEqual([moved.routes, moved.moved, moved.said.length], [{}, {}, 1]);
});

test("a mounted site that isn't public is left out without naming its pages", () => {
  for (const [settings, moved] of [
    ["draft: true", {}],
    ["access: members", {}],
    ["pages: {index: {draft: true}}", { "/s/blog/ru/extra": "/s/ru/extra", "/s/blog/ru/fees": "/s/ru/fees" }],
    ["pages: {index: {visibility: private}, extra: {draft: true}}", { "/s/blog/ru/fees": "/s/ru/fees" }],
  ] as const) {
    const after = mountsAfter((put) => put("content/sites/ru/site.yaml", `${RU}${settings}\n`));
    assert.deepEqual([after.routes, after.languages, after.moved], [{}, {}, moved], settings);
    assert.equal(after.said.length, 1);
    assert.match(after.said[0]!, /^ru: not published at \/s\/blog\/ru, because the section's home page/);
  }
  const hidden = mountsAfter((put) => put("content/sites/ru/site.yaml", RU.replace("public", "private")));
  assert.deepEqual([hidden.routes, hidden.moved, hidden.said.length], [{}, {}, 1]);
  // One page only: the section stays, without that page and its language pair.
  for (const settings of ["pages: {fees: {draft: true}}", "pages: {fees: {visibility: private}}", "pages: {fees: {access: members}}"]) {
    const one = mountsAfter((put) => put("content/sites/ru/site.yaml", `${RU}${settings}\n`));
    assert.deepEqual(one.routes, { "/s/ru": "/s/blog/ru", "/s/ru/extra": "/s/blog/ru/extra" }, settings);
    assert.deepEqual([one.languages, one.moved, one.said.length], [{}, {}, 1]);
  }
  const original = mountsAfter((put) => put("content/sites/blog/site.yaml", `${BLOG}pages: {fees: {draft: true}}\n`));
  assert.deepEqual([original.routes, original.languages, original.said.length], [PUBLISHED, {}, 1]);
});

test("nobody's address is led away", () => {
  // The parent got a page with the section's name: that page keeps its address.
  const page = mountsAfter((put) => put("content/sites/blog/pages/ru.mdx", "# Page"));
  assert.deepEqual([page.routes, page.moved], [{}, { "/s/blog/ru/extra": "/s/ru/extra", "/s/blog/ru/fees": "/s/ru/fees" }]);
  // Also while the parent's site.yaml is broken, and when the name is one of its redirects.
  const broken = mountsAfter((put) => {
    put("content/sites/blog/pages/ru.mdx", "# Page");
    put("content/sites/blog/site.yaml", "title: 7\n");
  });
  assert.equal(broken.moved["/s/blog/ru"], undefined);
  const redirect = mountsAfter((put) => put("content/sites/blog/site.yaml", `${BLOG}redirects: {ru: ru/fees}\n`));
  assert.deepEqual([redirect.routes, redirect.moved["/s/blog/ru"]], [{}, undefined]);

  // Two sites claim one section: the first by name that fits has it, and both hear about it.
  const second = (put: (file: string, body: string) => void, settings = "") => {
    put("content/sites/alt/site.yaml", RU + settings);
    for (const p of ["index", "fees", "news"]) put(`content/sites/alt/pages/${p}.mdx`, "# Page");
  };
  const two = mountsAfter((put) => second(put));
  assert.deepEqual(Object.keys(two.routes).sort(), ["/s/alt", "/s/alt/fees", "/s/alt/news"]);
  assert.deepEqual([two.moved, two.said], [{}, [
    'alt: published at /s/blog/ru, but site "ru" asks for the same section and is left out: remove one of the two mounts',
    'ru: not published at /s/blog/ru, because site "alt" is already published there (the first by name has it): remove one of the two mounts',
  ]]);
  const fits = mountsAfter((put) => second(put, "pages: {index: {draft: true}}\n"));
  assert.deepEqual([fits.routes, fits.moved, fits.said.length], [PUBLISHED, {}, 1]);
});

test("the build step writes both files and goes on, naming what it left out", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mount-step-"));
  const put = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), body);
  };
  try {
    put("config/sources.yaml", "customers:\n  - id: demo\n    sources: [{self: true}]\n");
    for (const site of ["blog", "ru"]) for (const page of ["index", "fees"]) put(`content/sites/${site}/pages/${page}.mdx`, "# Page");
    put("content/sites/blog/site.yaml", `${BLOG}draft: true\n`);
    put("content/sites/ru/site.yaml", `${RU}redirects: {old: blog/fees}\n`);
    const root = process.cwd();
    const run = spawnSync(path.join(root, "node_modules/.bin/tsx"), ["--tsconfig", path.join(root, "tsconfig.json"), "--conditions=import", path.join(root, "scripts/build-site-redirects.ts")], { cwd: dir, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const errors = run.stderr.split("\n").filter((l) => l.startsWith("[site-redirects]"));
    assert.equal(errors.length, 2, run.stderr);
    assert.match(errors[0]!, /ERROR ru: old doesn't redirect to blog\/fees, because .*; the build continues$/);
    assert.match(errors[1]!, /ERROR ru: not published at \/s\/blog\/ru, because .*; the build continues$/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "generated/site-redirects.json"), "utf8")), []);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "generated/site-mounts.json"), "utf8")), {
      routes: {},
      languages: {},
      moved: { "/s/blog/ru": "/s/ru", "/s/blog/ru/fees": "/s/ru/fees" },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
