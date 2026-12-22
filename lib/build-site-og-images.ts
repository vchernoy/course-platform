import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { findCollectionItem } from "@/lib/content-roots";
import { SIGNED_OUT_SITE_VIEWER, sitePageView } from "@/lib/site-access";
import { safeSiteAssetFilePath } from "@/lib/site-assets";
import { SITE_OG_ALIASES, SITE_OG_DIRECTORY, SITE_OG_MANIFEST, siteCardFile, siteOgKey, type SiteOgManifest } from "@/lib/site-og-images";
import { listSiteSlugs, loadSite } from "@/lib/sites";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function imageExtension(bytes: Buffer): "png" | "jpg" | null {
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  return null;
}

function sha256(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Crawlers fetch covers far more often than people do, and a 1200x630 PNG screenshot is ~400 KB.
 * Re-encode PNG covers as JPEG (transparent areas on white) and keep whichever file is smaller.
 * JPEG covers are already compact and are copied unchanged. The name hashes the bytes actually
 * served, so the immutable URL changes exactly when the file does. `legacyName` is the name #262
 * gave the unconverted PNG (a hash of the source), which crawlers may still hold.
 */
export async function siteOgFile(bytes: Buffer): Promise<{ name: string; bytes: Buffer; legacyName?: string } | null> {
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
      return { name: `${sha256(jpeg)}.jpg`, bytes: jpeg, legacyName: `${sha256(bytes)}.png` };
    }
  }
  return { name: `${sha256(bytes)}.${extension}`, bytes };
}

/** The same cover for an article card; one sharp cannot decode is copied, so the file always exists. */
async function siteCardBytes(cover: Buffer): Promise<Buffer> {
  try {
    return await sharp(cover).resize(640, 336, { fit: "cover" }).flatten({ background: "#ffffff" }).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
  } catch {
    return cover;
  }
}

/**
 * Export covers only for already-open, fully public pages from deploy-time content snapshots.
 * A dir: source can change its access or release rules without a new deploy, so never copy it out.
 * Keep old files out of subsequent builds, including when a page is unpublished.
 */
export async function buildSiteOgImages(nowMs = Date.now()): Promise<SiteOgManifest> {
  const output = path.join(process.cwd(), "public", SITE_OG_DIRECTORY);
  const manifestPath = path.join(process.cwd(), SITE_OG_MANIFEST);
  const aliasesPath = path.join(process.cwd(), SITE_OG_ALIASES);
  fs.rmSync(output, { recursive: true, force: true });
  fs.rmSync(manifestPath, { force: true });
  fs.rmSync(aliasesPath, { force: true });
  fs.mkdirSync(output, { recursive: true });
  const manifest: SiteOgManifest = Object.create(null);
  // Old PNG name -> served JPEG name, for covers that are still exported this build (next.config redirects).
  const aliases: Record<string, string> = Object.create(null);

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
      fs.writeFileSync(path.join(output, siteCardFile(file.name)), await siteCardBytes(file.bytes));
      manifest[siteOgKey(siteSlug, pageSlug)] = file.name;
      if (file.legacyName) aliases[file.legacyName] = file.name;
    }
  }
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
  fs.writeFileSync(aliasesPath, `${JSON.stringify(aliases)}\n`);
  return manifest;
}
