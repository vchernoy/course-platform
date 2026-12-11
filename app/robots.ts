import type { MetadataRoute } from "next";
import { PLATFORM_URL } from "@/lib/brand";

/** /robots.txt: everything public may be crawled (pages say noindex themselves); the sitemap lists them. */
export default function robots(): MetadataRoute.Robots {
  const base = (process.env.SITE_URL || PLATFORM_URL).replace(/\/+$/, "");
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/admin", "/api/", "/dashboard", "/sign-in", "/sign-up"] },
    sitemap: `${base}/sitemap.xml`,
  };
}
