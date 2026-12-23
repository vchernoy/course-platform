import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildSiteRedirects, resolveSiteRedirect, siteRedirectsFor } from "../lib/site-redirects";
import { legacyInputPath, sitePageRedirects } from "../lib/site-redirect-manifest";
import { validateSiteContent } from "../lib/sites";

test("only exact, local, unreserved page moves", () => {
  for (const target of ["https://example.org", "a/b/c", "../b", "a/..", "a/index", "a/opengraph-image", "a/*", "a/b?c", 1]) {
    assert.throws(() => validateSiteContent({ title: "Site", navigation: [], redirects: { old: target } }));
  }
});

test("one hop to public content of the same customer, never a page override", () => {
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moves-"));
  function put(file: string, body: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
  try {
    process.chdir(dir);
    put("config/sources.yaml", "customers:\n  - id: demo\n    sources: [{self: true}]\n  - id: other\n    sources: [{dir: other}]\n");
    for (const s of ["content/sites/a", "content/sites/b", "other/content/sites/c"]) {
      put(s + "/site.yaml", "title: Site\nnavigation: []\nvisibility: public\npages: {hidden: {access: members}}\n" +
        (s.endsWith("/a") ? "redirects: {old: b/post}\n" : ""));
      for (const p of ["index", "post", "hidden"]) put(s + "/pages/" + p + ".mdx", "# Page");
    }
    const moves = buildSiteRedirects();
    assert.deepEqual(moves, [{ source: "/s/a/old", destination: "/s/b/post" }]);
    assert.deepEqual(sitePageRedirects(moves).map(r => r.source), ["/s/a/old", "/s/a/old/opengraph-image"]);
    assert.equal(legacyInputPath("/s/b/post", moves), "/s/a/old");
    assert.equal(legacyInputPath("/s/b/other", moves), undefined);
    // Never followed, and never a reason to stop the build: the site's other redirects stay.
    for (const [from, to, why] of [
      ["post", "b/post", /the page "post" still exists/],
      ["x", "b/hidden", /doesn't exist or isn't open to everyone/],
      ["x", "b/missing", /doesn't exist or isn't open to everyone/],
      ["x", "c/post", /this customer has no site "c"/],
      ["x", "gone/post", /this customer has no site "gone"/],
      ["x", "a/old", /moves on to another address/],
    ] as const) {
      const site = { title: "Site", navigation: [], redirects: { [from]: to, fine: "b/post" } };
      // `a` on disk redirects "old" already (the chain above).
      const said: string[] = [];
      assert.deepEqual(siteRedirectsFor("a", site, (slug, reason) => said.push(`${slug}: ${reason}`)), [{ source: "/s/a/fine", destination: "/s/b/post" }], to);
      assert.equal(said.length, 1);
      assert.match(said[0]!, why);
      assert.throws(() => resolveSiteRedirect("a", site, from), why);
    }
    // An ordinary edit of the target page or its site.
    const target = (settings: string) => put("content/sites/b/site.yaml", `title: Site\nnavigation: []\n${settings}\n`);
    for (const settings of [
      "visibility: public\npages: {post: {draft: true}}",
      "visibility: public\npages: {post: {visibility: private}}",
      "visibility: public\npages: {post: {opensAt: 2999-01-01T00:00-07:00}}",
      "visibility: public\ndraft: true",
      "visibility: private",
      "visibility: unlisted",
      "visibility: public\nmount: a/section",
      "visibility: public\nredirects: {post: a/index-2}",
    ]) {
      target(settings);
      const said: string[] = [];
      assert.deepEqual(buildSiteRedirects((slug, reason) => said.push(`${slug}: ${reason}`)).filter((r) => r.source === "/s/a/old"), [], settings);
      assert.ok(said.some((s) => s.startsWith("a: old doesn't redirect to b/post, because ")), settings);
    }
    fs.rmSync("content/sites/b/site.yaml");
    const said: string[] = [];
    assert.deepEqual(buildSiteRedirects((slug, reason) => said.push(`${slug}: ${reason}`)), []);
    assert.deepEqual(said, ['a: old doesn\'t redirect to b/post, because this customer has no site "b" (content/sites/b/site.yaml)']);
    // The target's own site.yaml is broken: that redirect is left out and the build goes on.
    const skipped: string[] = [];
    put("content/sites/b/site.yaml", "title: Site\nnavigation: []\nvisibility: everyone\n");
    assert.deepEqual(buildSiteRedirects((site, why) => skipped.push(`${site}: ${why}`)), []);
    assert.equal(skipped.length, 1);
    assert.match(skipped[0]!, /^a: old doesn't redirect to b\/post, because site "b" can't be loaded: site\.yaml/);
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
