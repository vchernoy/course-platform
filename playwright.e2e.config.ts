import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end checkout against a deployed preview with Stripe sandbox keys (#64; docs/e2e-stripe.md).
 * Not part of `npm run test:browser`: run with `npm run test:e2e`. Skips unless its env is set.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "*.e2e.ts",
  timeout: 5 * 60_000,
  retries: 0,
  use: {
    baseURL: process.env.E2E_BASE_URL,
    trace: "off",
    // The Vercel protection bypass is added per request, to the preview only (tests/e2e/checkout.e2e.ts).
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
