import assert from "node:assert/strict";
import { it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VideoPlayer, type VideoPlayerProps } from "../components/mdx/VideoPlayer";
import { clerkHost, reportOnlyPolicy } from "../lib/content-security-policy";
import { BUNNY_TUS_ENDPOINT } from "../lib/recording-upload-client";
import nextConfig from "../next.config";

const header = (rule: { headers: { key: string; value: string }[] } | undefined, key: string) =>
  rule?.headers.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;

it("forbids framing by other sites on every route (#91)", async () => {
  const rules = (await nextConfig.headers?.()) ?? [];
  const all = rules.find((r) => r.source === "/:path*");
  assert.ok(all, "a header rule for all routes");
  assert.equal(header(all, "X-Frame-Options"), "SAMEORIGIN");
  assert.equal(header(all, "X-Content-Type-Options"), "nosniff");
});

it("leaves the CSP of asset routes to the routes, so the SVG sandbox is kept (#88)", async () => {
  const rules = (await nextConfig.headers?.()) ?? [];
  const csp = rules.filter((r) => header(r, "Content-Security-Policy"));
  assert.equal(csp.length, 1, "one rule sets a CSP");
  assert.equal(header(csp[0], "Content-Security-Policy"), "frame-ancestors 'self'");
  // Same matching as Next.js: the source is a path-to-regexp pattern anchored to the whole path.
  const re = new RegExp(`^${csp[0].source}$`);
  for (const p of ["/", "/admin", "/offerings/x/lesson", "/api/stripe/webhook", "/sites/a/page"]) {
    assert.ok(re.test(p), `CSP applies to ${p}`);
  }
  for (const p of ["/api/site-assets/s/a.svg", "/api/offering-assets/o/img/a.svg"]) {
    assert.ok(!re.test(p), `route sets its own CSP on ${p}`);
  }
});

/** The policy as directive → sources. */
const directives = (policy: string) =>
  new Map(policy.split("; ").map((d) => [d.split(" ")[0]!, d.split(" ").slice(1)] as const));
const pk = (kind: "live" | "test", host: string) => `pk_${kind}_${Buffer.from(`${host}$`).toString("base64")}`;

it("sends the full policy as report-only next to the enforced frame-ancestors, not on asset routes", async () => {
  const rules = (await nextConfig.headers?.()) ?? [];
  const full = rules.filter((r) => header(r, "Content-Security-Policy-Report-Only"));
  assert.deepEqual(full.map((r) => r.source), ["/((?!api/site-assets/|api/offering-assets/).*)", "/admin/:path*"]);
  assert.equal(header(full[0], "Content-Security-Policy"), "frame-ancestors 'self'");
  const value = header(full[0], "Content-Security-Policy-Report-Only")!;
  // One header line that a server accepts, and nothing sent anywhere.
  assert.match(value, /^[\x20-\x7e]+$/);
  assert.doesNotMatch(value, /report-(uri|to)/);
});

it("the admin's policy adds only Bunny's upload host, for sending recordings (#20)", async () => {
  const rules = (await nextConfig.headers?.()) ?? [];
  const [site, admin] = rules.map((r) => header(r, "Content-Security-Policy-Report-Only")).filter((v) => v !== undefined).map(directives);
  assert.deepEqual(admin!.get("connect-src"), [...site!.get("connect-src")!, new URL(BUNNY_TUS_ENDPOINT).origin]);
  admin!.delete("connect-src");
  site!.delete("connect-src");
  assert.deepEqual(admin, site);
});

it("the full policy: this site, plus Clerk's host from the key, its bot check, videos and Stripe's checkout", () => {
  const d = directives(reportOnlyPolicy({ NODE_ENV: "production", NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: pk("live", "clerk.school.example") }));
  assert.deepEqual(d.get("default-src"), ["'self'"]);
  assert.deepEqual(d.get("script-src"), ["'self'", "'unsafe-inline'", "https://clerk.school.example", "https://challenges.cloudflare.com", "https://*.protect.clerk.com"]);
  assert.deepEqual(d.get("connect-src"), ["'self'", "https://clerk.school.example", "https://*.protect.clerk.com:*"]);
  assert.deepEqual(d.get("worker-src"), ["'self'", "blob:"]);
  assert.deepEqual(d.get("form-action"), ["'self'", "https://checkout.stripe.com"]);
  assert.deepEqual(d.get("object-src"), ["'none'"]);
  assert.deepEqual(d.get("base-uri"), ["'self'"]);
  assert.deepEqual(d.get("frame-ancestors"), ["'self'"]);
});

it("development needs eval, and a development Clerk instance its telemetry host", () => {
  const d = directives(reportOnlyPolicy({ NODE_ENV: "development", NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: pk("test", "calm-fox-1.clerk.accounts.dev") }));
  assert.ok(d.get("script-src")!.includes("'unsafe-eval'"));
  assert.ok(d.get("connect-src")!.includes("https://clerk-telemetry.com"));
});

it("a missing or odd key adds no host", () => {
  assert.equal(clerkHost(pk("live", "clerk.school.example")), "clerk.school.example");
  for (const key of [undefined, "", "pk_live_", "sk_live_abc", "pk_live_bm8gZG9sbGFy", pk("live", "a.example; script-src *"), pk("live", "localhost")]) {
    assert.equal(clerkHost(key), null, String(key));
    assert.deepEqual(directives(reportOnlyPolicy({ NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: key })).get("connect-src")!.slice(0, 2), ["'self'", "https://*.protect.clerk.com:*"]);
  }
});

it("allows the iframe of every video provider the lessons can embed", () => {
  const videos: VideoPlayerProps[] = [
    { provider: "youtube", videoId: "dQw4w9WgXcQ" },
    { provider: "vimeo", videoId: "123456789" },
    { provider: "cloudflare", playbackId: "a".repeat(32) },
    { provider: "bunny", libraryId: "12345", videoId: "00000000-0000-4000-8000-000000000001" },
  ];
  const frameOrigin = (v: VideoPlayerProps) => new URL(/<iframe src="([^"]+)"/.exec(renderToStaticMarkup(createElement(VideoPlayer, v)))![1]!).origin;
  const before = process.env.NEXT_PUBLIC_CLOUDFLARE_STREAM_CUSTOMER;
  try {
    for (const customer of ["", "customer-abc123.cloudflarestream.com"]) {
      process.env.NEXT_PUBLIC_CLOUDFLARE_STREAM_CUSTOMER = customer;
      const allowed = directives(reportOnlyPolicy()).get("frame-src")!;
      for (const v of videos) assert.ok(allowed.includes(frameOrigin(v)), `${v.provider} ${frameOrigin(v)}`);
    }
  } finally {
    if (before === undefined) delete process.env.NEXT_PUBLIC_CLOUDFLARE_STREAM_CUSTOMER;
    else process.env.NEXT_PUBLIC_CLOUDFLARE_STREAM_CUSTOMER = before;
  }
});
