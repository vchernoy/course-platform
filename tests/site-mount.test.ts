import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildSiteMounts } from "../lib/build-site-mounts";
import { siteMountRedirects, unpublishedMountRedirects } from "../lib/site-redirect-manifest";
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
    for (const settings of ["mount: b/ru\nmountTranslations: [post]", "mount: b/ru\nlanguage: ru\nmountTranslations: [draft]", "mount: c/ru", "mount: b/post", "mount: b/ru\nmountPages: {missing: foo}", "mount: b/ru\nmountPages: {post: home}", "mount: b/ru\nmountPages: {index: course}", "mount: b/ru\nmountPages: {index: course, hidden: index}"]) {
      setMount(settings);
      assert.throws(() => buildSiteMounts(), settings);
    }

    // A mistake in the parent's own site.yaml: the build goes on without the section.
    const skipped: string[] = [];
    const skip = (site: string, why: string) => skipped.push(`${site}: ${why}`);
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
    // A mount that names another customer's site stops the build even when that site is broken.
    put("other/content/sites/c/site.yaml", "title: 7\n");
    setMount("mount: c/ru");
    assert.throws(() => buildSiteMounts(undefined, skip));
    assert.equal(skipped.length, 1);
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
