import { readSiteMounts, siteMountRedirects, sitePageRedirects, unpublishedMountRedirects } from "./lib/site-redirect-manifest";
import type { NextConfig } from "next";
import { siteOgAliasRedirects } from "./lib/site-og-images";
import { reportOnlyPolicy } from "./lib/content-security-policy";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  { key: "X-DNS-Prefetch-Control", value: "on" },
  // No framing by other sites (clickjacking on admin pages, #91). Only frame-ancestors is enforced
  // (below); X-Frame-Options covers browsers without it. Iframes we embed (videos) are unaffected.
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
];

// Next.js applies config headers first and a route's own header only when it is not set yet, so a
// global Content-Security-Policy would replace the sandbox CSP that the asset routes send for SVGs
// (#88). Those routes set their own CSP (with frame-ancestors) in assetSecurityHeaders.
const frameAncestors = { key: "Content-Security-Policy", value: "frame-ancestors 'self'" };
// The full policy blocks nothing yet: browsers only write to the console what it would block.
const fullPolicy = { key: "Content-Security-Policy-Report-Only", value: reportOnlyPolicy() };
const adminPolicy = { key: "Content-Security-Policy-Report-Only", value: reportOnlyPolicy(process.env, { admin: true }) };
const OWN_CSP_ROUTES = "/((?!api/site-assets/|api/offering-assets/).*)";

const mounts = readSiteMounts();
const nextConfig: NextConfig = {
  env: { CP_SITE_MOUNTS: JSON.stringify(mounts.routes), CP_SITE_TRANSLATIONS: JSON.stringify(mounts.languages) },
  // Route and action authorization uses forbidden() and app/forbidden.tsx.
  experimental: { authInterrupts: true },
  // Content and config are read with fs at request time; make sure server bundles include them,
  // including GitHub sources cloned into external-content/ before the build (docs/content-sources.md)
  // and the asset, self-test and preview indexes the prebuild step writes.
  outputFileTracingIncludes: {
    "/**": ["./content/**/*", "./config/**/*", "./external-content/**/*", "./external-content/source-provenance.json", "./generated/asset-index.json", "./generated/self-test-index.json", "./generated/site-og-images.json", "./generated/site-redirects.json", "./generated/site-mounts.json"],
  },
  async redirects() {
    return [
      {
        source: "/courses/investing-basics/:lesson",
        destination: "/offerings/investing-basics-2026-05/:lesson",
        permanent: false,
      },
      ...siteOgAliasRedirects(),
      ...sitePageRedirects(),
      ...siteMountRedirects(mounts.routes),
      ...unpublishedMountRedirects(mounts.moved),
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        // File names are content hashes (see lib/build-site-og-images.ts), so a file never changes.
        source: "/site-og/:file",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        // The path has the ActiveMD version (lib/active-render-assets.ts), so a file never changes.
        source: "/active-md-render/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: OWN_CSP_ROUTES,
        headers: [frameAncestors, fullPolicy],
      },
      {
        // The last rule for a header wins. A tab keeps the policy of the page it was opened on, so
        // before the policy is enforced, links into the admin must load the page in full.
        source: "/admin/:path*",
        headers: [adminPolicy],
      },
    ];
  },
};

export default nextConfig;
