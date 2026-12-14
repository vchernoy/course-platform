import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { findCollectionItem } from "@/lib/content-roots";
import { SIGNED_OUT_SITE_VIEWER, sitePageView } from "@/lib/site-access";
import { safeSiteAssetFilePath } from "@/lib/site-assets";
import { SITE_OG_DIRECTORY, SITE_OG_MANIFEST, siteOgKey, type SiteOgManifest } from "@/lib/site-og-images";
import { listSiteSlugs, loadSite } from "@/lib/sites";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function imageExtension(bytes: Buffer): "png" | "jpg" | null {
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  return null;
}

/**
 * Export covers only for already-open, fully public pages from deploy-time content snapshots.
 * A dir: source can change its access or release rules without a new deploy, so never copy it out.
 * Keep old files out of subsequent builds, including when a page is unpublished.
 */
export function buildSiteOgImages(nowMs = Date.now()): SiteOgManifest {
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
      const extension = imageExtension(bytes);
      if (!extension) continue;
      const hash = createHash("sha256").update(bytes).digest("hex");
      const name = `${hash}.${extension}`;

      // No original asset paths or site/page slugs go into the publicly served directory.
      fs.writeFileSync(path.join(output, name), bytes);
      manifest[siteOgKey(siteSlug, pageSlug)] = name;
    }
  }
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
  return manifest;
}
