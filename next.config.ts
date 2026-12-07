import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  { key: "X-DNS-Prefetch-Control", value: "on" },
  // No framing by other sites (clickjacking on admin pages, #91). Only frame-ancestors, not a full
  // CSP; X-Frame-Options covers browsers without frame-ancestors. Iframes we embed (videos) are
  // unaffected.
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
];

const nextConfig: NextConfig = {
  // Route and action authorization uses forbidden() and app/forbidden.tsx.
  experimental: { authInterrupts: true },
  // Content and config are read with fs at request time; make sure server bundles include them,
  // including GitHub sources cloned into external-content/ before the build (docs/content-sources.md).
  outputFileTracingIncludes: {
    "/**": ["./content/**/*", "./config/**/*", "./external-content/**/*", "./brand/fonts/*"],
  },
  async redirects() {
    return [
      {
        source: "/courses/investing-basics/:lesson",
        destination: "/offerings/investing-basics-2026-05/:lesson",
        permanent: false,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
