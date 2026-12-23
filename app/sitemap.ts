import type { MetadataRoute } from "next";
import { platformOrigin } from "@/lib/brand";
import { deployedIndexablePaths } from "@/lib/sitemap";

/** /sitemap.xml: the public pages search engines may index (lib/sitemap.ts). */
export const dynamic = "force-dynamic";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = platformOrigin();
  return deployedIndexablePaths(Date.now()).map((path) => ({ url: path === "/" ? `${base}/` : `${base}${path}` }));
}
