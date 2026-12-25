import fs from "fs";
import path from "path";
import { containedFileRealPath, siteDir } from "@/lib/content-roots";
import { resolveUnderAssetsRoot } from "@/lib/offering-assets";
import { assertSafeAssetSegments, assertSafeSlug } from "@/lib/slug";


export function siteAssetsDir(siteSlug: string): string | null {
  assertSafeSlug("siteSlug", siteSlug);
  const dir = siteDir(siteSlug);
  return dir ? path.join(/*turbopackIgnore: true*/ dir, "assets") : null;
}

/** Build `/api/site-assets/...` URL for a path relative to `assets/` (or pass through absolute/http URLs). */
export function buildSiteAssetHref(siteSlug: string, pathOrFile: string): string {
  const s = pathOrFile.trim();
  if (!s) return "";
  if (s.startsWith("http://") || s.startsWith("https://")) return s;
  if (s.startsWith("/")) return s;

  const encoded = s
    .split("/")
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");

  return `/api/site-assets/${siteSlug}/${encoded}`;
}

/** An optional pre-sized list rendition next to a configured site cover. */
export function siteCoverThumbnailPath(image: string): string {
  return image.replace(/\.(png|jpe?g)$/i, ".thumb.jpg");
}

export function safeSiteAssetFilePath(siteSlug: string, segments: string[]): string | null {
  try {
    assertSafeSlug("siteSlug", siteSlug);
    assertSafeAssetSegments(segments);
  } catch {
    return null;
  }
  const root = siteAssetsDir(siteSlug);
  if (!root) return null;
  const resolved = resolveUnderAssetsRoot(root, segments);
  if (!resolved) return null;
  // Real location must stay inside this site's assets/ (no symlinks out).
  return containedFileRealPath(resolved, root);
}
