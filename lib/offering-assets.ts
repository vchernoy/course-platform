import fs from "fs";
import path from "path";
import { containedFileRealPath, offeringDir } from "@/lib/content-roots";
import { assertSafeAssetSegments, assertSafeSlug, isSafeSlug } from "@/lib/slug";


/** `assets/` folder of an offering, or null when no configured source has the offering. */
export function offeringAssetsDir(offeringSlug: string): string | null {
  const dir = offeringDir(offeringSlug);
  return dir ? path.join(/*turbopackIgnore: true*/ dir, "assets") : null;
}

/** Rewrite markdown images so ../assets/foo resolves under this offering. */
export function rewriteLessonAssetUrls(source: string, offeringSlug: string): string {
  if (!isSafeSlug(offeringSlug)) return source;
  const base = `](/api/offering-assets/${offeringSlug}/`;
  return source.replace(/\]\(\.\.\/assets\//g, base);
}

/**
 * The URL `<CourseImage src>` and lesson Markdown images (the `img` mapper) load: http(s) and
 * absolute paths pass through, anything else is a path under the offering's `assets/`.
 */
export function buildOfferingAssetHref(offeringSlug: string, src: string): string {
  const s = src.trim();
  if (!s) return "";
  if (s.startsWith("http://") || s.startsWith("https://")) return s;
  if (s.startsWith("/")) return s;

  const encoded = s
    .split("/")
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");

  return `/api/offering-assets/${offeringSlug}/${encoded}`;
}

export function resolveUnderAssetsRoot(rootDir: string, segments: string[]): string | null {
  if (segments.length === 0) return null;
  const resolved = path.normalize(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ rootDir, ...segments));
  const prefix = path.normalize(/*turbopackIgnore: true*/ `${rootDir}${path.sep}`);
  if (!resolved.startsWith(prefix)) return null;
  return resolved;
}

export function safeAssetFilePath(offeringSlug: string, segments: string[]): string | null {
  try {
    assertSafeSlug("offeringSlug", offeringSlug);
    assertSafeAssetSegments(segments);
  } catch {
    return null;
  }
  const root = offeringAssetsDir(offeringSlug);
  if (!root) return null;
  const resolved = resolveUnderAssetsRoot(root, segments);
  if (!resolved) return null;
  // Real location must stay inside this offering's assets/ (no symlinks out, e.g. to config/).
  return containedFileRealPath(resolved, root);
}

const EXT_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
};

/**
 * Extra headers for a served asset. An SVG opened directly is a document on this origin and could
 * run its own script (#88); this CSP stops that and has no effect on SVGs shown with <img>.
 */
export function assetSecurityHeaders(filePath: string): Record<string, string> {
  // These routes are left out of the global CSP in next.config.ts, so frame-ancestors (#91) is set here.
  return path.extname(filePath).toLowerCase() === ".svg"
    ? {
        "Content-Security-Policy":
          "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'",
      }
    : { "Content-Security-Policy": "frame-ancestors 'self'" };
}

/**
 * The asset routes' one 404: a missing file and a file the viewer may not see (a draft lesson's,
 * a group page's) get the same answer, so a URL never tells whether a hidden file exists. Never
 * stored, so a file that opens later isn't served a stale 404.
 */
export function assetNotFound(): Response {
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "private, no-store" } });
}

export function mimeForFile(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return EXT_MIME[ext] ?? "application/octet-stream";
}
