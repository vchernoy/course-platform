import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildSiteOgImages } from "../lib/build-site-og-images";
import { DEFAULT_SITE_OG_IMAGE, legacySiteOgRedirect, siteOgImage } from "../lib/site-og-images";

const NOW = Date.parse("2027-01-05T12:00:00Z");
const CONFIG = `
title: Test site
visibility: public
navigation: []
pages:
  index: { image: cover.png }
  article: { image: cover.png }
  withdrawn: { image: withdrawn.png }
  draft: { image: draft.png, draft: true }
  scheduled: { image: scheduled.png, opensAt: 2027-01-10 }
  hidden: { image: hidden.png, visibility: private }
  unlisted: { image: unlisted.png, visibility: unlisted }
  members: { image: members.png, access: members }
  group: { image: group.png, access: group:students }
`;

test("published covers have content-addressed URLs; closed pages and mutable sources use the neutral image", async () => {
  const cwd = process.cwd();
  const samplePng = fs.readFileSync(path.resolve(cwd, "app/opengraph-image.png"));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "site-og-test-"));
  const write = (rel: string, value: string | Buffer) => {
    const file = path.join(temp, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  };
  try {
    write("config/sources.yaml", `customers:
  - id: test-customer
    sources:
      - self: true
      - dir: live
`);
    const dir = "content/sites/public-site";
    write(`${dir}/site.yaml`, CONFIG);
    for (const slug of ["index", "article", "withdrawn", "draft", "scheduled", "hidden", "unlisted", "members", "group", "no-cover"]) {
      write(`${dir}/pages/${slug}.mdx`, "# Test page");
      if (!["index", "article", "no-cover"].includes(slug)) {
        write(`${dir}/assets/${slug}.png`, Buffer.concat([samplePng, Buffer.from(slug)]));
      }
    }
    write(`${dir}/assets/cover.png`, samplePng);
    write("live/content/sites/local/site.yaml", "title: Local\nvisibility: public\nnavigation: []\npages: { index: { image: cover.png } }\n");
    write("live/content/sites/local/pages/index.mdx", "# Local");
    write("live/content/sites/local/assets/cover.png", Buffer.concat([samplePng, Buffer.from("live")]));

    process.chdir(temp);
    const first = buildSiteOgImages(NOW);
    const oldName = first["public-site/article"];
    assert.match(oldName!, /^[a-f0-9]{64}\.png$/);
    assert.equal(first["public-site/index"], oldName);
    const withdrawn = first["public-site/withdrawn"];
    assert.deepEqual(Object.keys(first).sort(), ["public-site/article", "public-site/index", "public-site/withdrawn"]);
    assert.deepEqual(fs.readdirSync("public/site-og").sort(), [oldName, withdrawn].sort());

    const updated = Buffer.concat([samplePng, Buffer.from("revision")]);
    write(`${dir}/assets/cover.png`, updated);
    write(`${dir}/site.yaml`, CONFIG.replace("withdrawn: { image: withdrawn.png }", "withdrawn: { image: withdrawn.png, visibility: private }"));
    const second = buildSiteOgImages(NOW);
    const newName = second["public-site/article"];
    assert.notEqual(newName, oldName);
    assert.deepEqual(fs.readdirSync("public/site-og"), [newName]);
    assert.deepEqual(fs.readFileSync(path.join("public/site-og", newName!)), updated);

    const image = siteOgImage("public-site", "article");
    assert.equal(image.url, `/site-og/${newName}`);
    assert.equal(image.type, "image/png");
    const legacy = legacySiteOgRedirect("public-site", "article");
    assert.equal(legacy.status, 307);
    assert.equal(legacy.headers.get("Location"), image.url);
    assert.match(legacy.headers.get("Cache-Control")!, /s-maxage=3600/);
    assert.equal(await legacy.text(), "");
    for (const slug of ["members", "group", "draft", "scheduled", "hidden", "unlisted", "no-cover", "withdrawn", "missing"]) {
      assert.equal(siteOgImage("public-site", slug), DEFAULT_SITE_OG_IMAGE, slug);
      assert.equal(legacySiteOgRedirect("public-site", slug).headers.get("Location"), DEFAULT_SITE_OG_IMAGE.url, slug);
    }
    assert.equal(siteOgImage("local", "index"), DEFAULT_SITE_OG_IMAGE);
  } finally {
    process.chdir(cwd);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
