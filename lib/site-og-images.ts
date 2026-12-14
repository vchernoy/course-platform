import { readFileSync } from "node:fs";
import path from "node:path";

export const SITE_OG_DIRECTORY = "site-og";
export const SITE_OG_MANIFEST = "generated/site-og-images.json";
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
  if (!file || !/^[0-9a-f]{64}\.(?:jpg|png)$/.test(file)) return DEFAULT_SITE_OG_IMAGE;
  return {
    url: `/${SITE_OG_DIRECTORY}/${file}`,
    type: file.endsWith(".png") ? "image/png" : "image/jpeg",
    alt: "Article cover",
  };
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
