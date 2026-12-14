import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { findCollectionItem } from "@/lib/content-roots";
import { SIGNED_OUT_SITE_VIEWER, sitePageView } from "@/lib/site-access";
import { safeSiteAssetFilePath } from "@/lib/site-assets";
import { SITE_OG_DIRECTORY, SITE_OG_MANIFEST, siteOgKey, type SiteOgManifest } from "@/lib/site-og-images";
import { listSiteSlugs, loadSite } from "@/lib/sites";

/** Bump when the encoder settings change, so re-encoded covers get new immutable URLs. */
const JPEG_ENCODING = "jpeg-q82-mozjpeg-white-v1";
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function imageExtension(bytes: Buffer): "png" | "jpg" | null {
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  return null;
}

/**
 * Crawlers fetch covers far more often than people do, and a 1200x630 PNG screenshot is ~400 KB.
 * Re-encode PNG covers as JPEG (transparent areas on white) and keep whichever file is smaller.
 * JPEG covers are already compact and are copied unchanged. The name hashes the source bytes plus
 * the encoder settings, so editing a cover or changing the encoder gives a new URL.
 */
export async function siteOgFile(bytes: Buffer): Promise<{ name: string; bytes: Buffer } | null> {
  const extension = imageExtension(bytes);
  if (!extension) return null;
  if (extension === "png") {
    let jpeg: Buffer | null = null;
    try {
      jpeg = await sharp(bytes).flatten({ background: "#ffffff" }).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
    } catch {
      // An image sharp cannot decode is still served as the original PNG.
    }
    if (jpeg && jpeg.length < bytes.length) {
      const hash = createHash("sha256").update(JPEG_ENCODING).update("\0").update(bytes).digest("hex");
      return { name: `${hash}.jpg`, bytes: jpeg };
    }
  }
  const hash = createHash("sha256").update(bytes).digest("hex");
  return { name: `${hash}.${extension}`, bytes };
}

/**
 * Export covers only for already-open, fully public pages from deploy-time content snapshots.
 * A dir: source can change its access or release rules without a new deploy, so never copy it out.
 * Keep old files out of subsequent builds, including when a page is unpublished.
 */
export async function buildSiteOgImages(nowMs = Date.now()): Promise<SiteOgManifest> {
  const output = path.join(process.cwd(), "public", SITE_OG_DIRECTORY);
  const manifestPath = path.join(process.cwd(), SITE_OG_MANIFEST);
  fs.rmSync(output, { recursive: true, force: true });
  fs.rmSync(manifestPath, { force: true });
  fs.mkdirSync(output, { recursive: true });
  const manifest: SiteOgManifest = Object.create(null);

  for (const siteSlug of listSiteSlugs()) {
    const item = findCollectionItem("sites", siteSlug);
    if (!item || item.root.sourceType === "dir") continue;
    const site = loadSite(siteSlug);
    for (const [pageSlug, settings] of Object.entries(site.pages ?? {})) {
      if (!settings.image || !sitePageView(site, pageSlug, SIGNED_OUT_SITE_VIEWER, nowMs)?.indexable) continue;

      const cover = safeSiteAssetFilePath(siteSlug, settings.image.split("/"));
      if (!cover) continue;
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(cover);
      } catch {
        continue;
      }
      const file = await siteOgFile(bytes);
      if (!file) continue;

      // No original asset paths or site/page slugs go into the publicly served directory.
      fs.writeFileSync(path.join(output, file.name), file.bytes);
      manifest[siteOgKey(siteSlug, pageSlug)] = file.name;
    }
  }
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
  return manifest;
}
