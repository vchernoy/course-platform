import assert from "node:assert/strict";
import { it } from "node:test";
import nextConfig from "../next.config";

it("forbids framing by other sites on every route (#91)", async () => {
  const rules = (await nextConfig.headers?.()) ?? [];
  const all = rules.find((r) => r.source === "/:path*");
  assert.ok(all, "a header rule for all routes");
  const get = (key: string) => all.headers.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;
  assert.equal(get("X-Frame-Options"), "SAMEORIGIN");
  assert.equal(get("Content-Security-Policy"), "frame-ancestors 'self'");
  // The other security headers are kept.
  assert.equal(get("X-Content-Type-Options"), "nosniff");
});
