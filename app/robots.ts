import type { MetadataRoute } from "next";
import { platformOrigin } from "@/lib/brand";

/** /robots.txt: everything public may be crawled (pages say noindex themselves); the sitemap lists them. */
export default function robots(): MetadataRoute.Robots {
  const base = platformOrigin();
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/admin", "/api/", "/dashboard", "/sign-in", "/sign-up"] },
    sitemap: `${base}/sitemap.xml`,
  };
}
