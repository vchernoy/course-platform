import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end checkout against a deployed preview with Stripe sandbox keys (#64; docs/e2e-stripe.md).
 * Not part of `npm run test:browser`: run with `npm run test:e2e`. Skips unless its env is set.
 */
const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "*.e2e.ts",
  timeout: 5 * 60_000,
  retries: 0,
  use: {
    baseURL: process.env.E2E_BASE_URL,
    trace: "off",
    ...(bypass ? { extraHTTPHeaders: { "x-vercel-protection-bypass": bypass, "x-vercel-set-bypass-cookie": "true" } } : {}),
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
