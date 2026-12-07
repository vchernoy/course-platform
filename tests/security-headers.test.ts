import assert from "node:assert/strict";
import { it } from "node:test";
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
