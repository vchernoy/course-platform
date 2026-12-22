import { readFileSync } from "node:fs";
import path from "node:path";

export const SITE_OG_DIRECTORY = "site-og";
export const SITE_OG_MANIFEST = "generated/site-og-images.json";
export const SITE_OG_ALIASES = "generated/site-og-aliases.json";
const SITE_OG_FILE = /^[0-9a-f]{64}\.(?:jpg|png)$/;
export const DEFAULT_SITE_OG_IMAGE = {
  url: "/opengraph-image.png",
  type: "image/png",
  width: 1200,
  height: 630,
  alt: "ActivePress",
};

export type SiteOgManifest = Record<string, string>;

export function siteOgKey(siteSlug: string, pageSlug: string) {
  return `${siteSlug}/${pageSlug}`;
}

let manifest: SiteOgManifest | undefined;

function siteOgManifest(): SiteOgManifest {
  if (manifest) return manifest;
  try {
    manifest = JSON.parse(readFileSync(path.join(/*turbopackIgnore: true*/ process.cwd(), SITE_OG_MANIFEST), "utf8"));
    return manifest ?? {};
  } catch {
    // Dev and builds without a generated index can still use the platform's static card.
    return {};
  }
}

export function siteOgImage(siteSlug: string, pageSlug: string) {
  const key = siteOgKey(siteSlug, pageSlug);
  const index = siteOgManifest();
  const file = Object.hasOwn(index, key) ? index[key] : undefined;
  if (!file || !SITE_OG_FILE.test(file)) return DEFAULT_SITE_OG_IMAGE;
  return {
    url: `/${SITE_OG_DIRECTORY}/${file}`,
    type: file.endsWith(".png") ? "image/png" : "image/jpeg",
    alt: "Article cover",
  };
}

/** The 640 px wide rendition written next to an exported cover: for cards that show it at 2x or a wide column. */
export function siteCardFile(cover: string) {
  return cover.replace(/\.(?:jpg|png)$/, "-640.jpg");
}

/** Undefined for closed pages, mutable sources and builds without the generated index. */
export function siteCardImage(siteSlug: string, pageSlug: string): string | undefined {
  const { url } = siteOgImage(siteSlug, pageSlug);
  return url === DEFAULT_SITE_OG_IMAGE.url ? undefined : siteCardFile(url);
}

/** Keep already-shared URLs usable without ever rendering an image on request. */
export function legacySiteOgRedirect(siteSlug: string, pageSlug: string) {
  return new Response(null, {
    status: 307,
    headers: {
      Location: siteOgImage(siteSlug, pageSlug).url,
      "Cache-Control": "public, max-age=0, s-maxage=3600",
    },
  });
}

/**
 * #262 published PNG covers under a hash of the PNG. Those covers are now served as JPEG under a
 * new name, so redirect the old URL for as long as the same cover is still exported. Read by
 * next.config at build time, after the prebuild step has written the file; the CDN answers these
 * redirects without invoking a function.
 */
export function siteOgAliasRedirects(cwd = process.cwd()) {
  let aliases: Record<string, unknown>;
  try {
    aliases = JSON.parse(readFileSync(path.join(cwd, SITE_OG_ALIASES), "utf8"));
  } catch {
    return [];
  }
  return Object.entries(aliases ?? {})
    .filter((entry): entry is [string, string] => SITE_OG_FILE.test(entry[0]) && typeof entry[1] === "string" && SITE_OG_FILE.test(entry[1]))
    .map(([from, to]) => ({ source: `/${SITE_OG_DIRECTORY}/${from}`, destination: `/${SITE_OG_DIRECTORY}/${to}`, permanent: false }));
}
