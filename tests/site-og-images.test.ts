import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { buildSiteOgImages, siteOgFile } from "../lib/build-site-og-images";
import { DEFAULT_SITE_OG_IMAGE, legacySiteOgRedirect, siteCardFile, siteCardImage, siteOgAliasRedirects, siteOgImage } from "../lib/site-og-images";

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
  // Covers with different pixels (a byte-only change can re-encode to the same JPEG).
  const variant = (n: number) => sharp(samplePng).linear(1, n * 3).png().toBuffer();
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
    const slugs = ["index", "article", "withdrawn", "draft", "scheduled", "hidden", "unlisted", "members", "group", "no-cover"];
    for (const [n, slug] of slugs.entries()) {
      write(`${dir}/pages/${slug}.mdx`, "# Test page");
      if (!["index", "article", "no-cover"].includes(slug)) write(`${dir}/assets/${slug}.png`, await variant(n + 1));
    }
    write(`${dir}/assets/cover.png`, samplePng);
    write("live/content/sites/local/site.yaml", "title: Local\nvisibility: public\nnavigation: []\npages: { index: { image: cover.png } }\n");
    write("live/content/sites/local/pages/index.mdx", "# Local");
    write("live/content/sites/local/assets/cover.png", Buffer.concat([samplePng, Buffer.from("live")]));

    process.chdir(temp);
    const first = await buildSiteOgImages(NOW);
    const oldName = first["public-site/article"];
    assert.match(oldName!, /^[a-f0-9]{64}\.jpg$/);
    assert.equal(first["public-site/index"], oldName);
    const withdrawn = first["public-site/withdrawn"];
    assert.deepEqual(Object.keys(first).sort(), ["public-site/article", "public-site/index", "public-site/withdrawn"]);
    assert.deepEqual(fs.readdirSync("public/site-og").sort(), [oldName!, withdrawn!].flatMap((name) => [name, siteCardFile(name)]).sort());
    // The PNG URL #262 published for the same cover redirects to the JPEG.
    const pngHash = (bytes: Buffer) => `${createHash("sha256").update(bytes).digest("hex")}.png`;
    assert.deepEqual(
      siteOgAliasRedirects().find((r) => r.source === `/site-og/${pngHash(samplePng)}`),
      { source: `/site-og/${pngHash(samplePng)}`, destination: `/site-og/${oldName}`, permanent: false },
    );
    assert.equal(siteOgAliasRedirects().length, 2);

    const updated = await variant(20);
    write(`${dir}/assets/cover.png`, updated);
    write(`${dir}/site.yaml`, CONFIG.replace("withdrawn: { image: withdrawn.png }", "withdrawn: { image: withdrawn.png, visibility: private }"));
    const second = await buildSiteOgImages(NOW);
    const newName = second["public-site/article"];
    assert.notEqual(newName, oldName);
    assert.deepEqual(fs.readdirSync("public/site-og").sort(), [newName!, siteCardFile(newName!)].sort());
    const served = fs.readFileSync(path.join("public/site-og", newName!));
    assert.ok(served.length < updated.length);
    assert.equal((await sharp(served).metadata()).format, "jpeg");
    // Aliases follow the covers that are still exported: the withdrawn and replaced ones are gone.
    assert.deepEqual(siteOgAliasRedirects().map((r) => [r.source, r.destination]), [[`/site-og/${pngHash(updated)}`, `/site-og/${newName}`]]);

    const image = siteOgImage("public-site", "article");
    assert.equal(image.url, `/site-og/${newName}`);
    assert.equal(image.type, "image/jpeg");
    const card = siteCardImage("public-site", "article");
    assert.equal(card, `/site-og/${siteCardFile(newName!)}`);
    const cardMeta = await sharp(fs.readFileSync(path.join("public", card!))).metadata();
    assert.deepEqual([cardMeta.format, cardMeta.width, cardMeta.height], ["jpeg", 640, 336]);
    const legacy = legacySiteOgRedirect("public-site", "article");
    assert.equal(legacy.status, 307);
    assert.equal(legacy.headers.get("Location"), image.url);
    assert.match(legacy.headers.get("Cache-Control")!, /s-maxage=3600/);
    assert.equal(await legacy.text(), "");
    for (const slug of ["members", "group", "draft", "scheduled", "hidden", "unlisted", "no-cover", "withdrawn", "missing"]) {
      assert.equal(siteOgImage("public-site", slug), DEFAULT_SITE_OG_IMAGE, slug);
      assert.equal(siteCardImage("public-site", slug), undefined, slug);
      assert.equal(legacySiteOgRedirect("public-site", slug).headers.get("Location"), DEFAULT_SITE_OG_IMAGE.url, slug);
    }
    assert.equal(siteOgImage("local", "index"), DEFAULT_SITE_OG_IMAGE);
  } finally {
    process.chdir(cwd);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("PNG covers become JPEG only when smaller; JPEG covers are copied unchanged", async () => {
  // A large transparent PNG: JPEG is smaller, and transparency is flattened onto white.
  const transparent = await sharp({ create: { width: 1200, height: 630, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await sharp({ create: { width: 600, height: 300, channels: 3, background: "#204080" } }).png().toBuffer(), left: 0, top: 0 }])
    .png({ compressionLevel: 0 })
    .toBuffer();
  const converted = await siteOgFile(transparent);
  assert.match(converted!.name, /^[a-f0-9]{64}\.jpg$/);
  assert.ok(converted!.bytes.length < transparent.length);
  const { data } = await sharp(converted!.bytes).raw().toBuffer({ resolveWithObject: true });
  const corner = (1200 * 629 + 1199) * 3;
  assert.ok(data[corner]! > 245 && data[corner + 1]! > 245 && data[corner + 2]! > 245, "transparent area is white");
  // The name hashes the served JPEG: bytes outside the image data don't change it, pixels do.
  assert.equal(converted!.name, `${createHash("sha256").update(converted!.bytes).digest("hex")}.jpg`);
  assert.equal((await siteOgFile(Buffer.concat([transparent, Buffer.from("x")])))!.name, converted!.name);
  assert.equal(converted!.legacyName, `${createHash("sha256").update(transparent).digest("hex")}.png`);

  // A tiny PNG compresses better than JPEG, so the original stays.
  const tiny = await sharp({ create: { width: 1, height: 1, channels: 3, background: "#ffffff" } }).png().toBuffer();
  const kept = await siteOgFile(tiny);
  assert.match(kept!.name, /^[a-f0-9]{64}\.png$/);
  assert.deepEqual(kept!.bytes, tiny);
  assert.equal(kept!.legacyName, undefined);

  const jpeg = await sharp({ create: { width: 1200, height: 630, channels: 3, background: "#336699" } }).jpeg().toBuffer();
  const copied = await siteOgFile(jpeg);
  assert.match(copied!.name, /^[a-f0-9]{64}\.jpg$/);
  assert.deepEqual(copied!.bytes, jpeg);

  assert.equal(await siteOgFile(Buffer.from("GIF89a")), null);
});
