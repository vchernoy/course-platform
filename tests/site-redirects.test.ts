import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildSiteRedirects, siteRedirectsFor } from "../lib/site-redirects";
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
    for (const [from, to] of [["post", "b/post"], ["x", "b/hidden"], ["x", "b/missing"], ["x", "c/post"], ["x", "a/old"]] as const) {
      assert.throws(() => siteRedirectsFor("a", { title: "Site", navigation: [], redirects: { [from]: to } }));
    }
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
