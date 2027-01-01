import { defineConfig, devices } from "@playwright/test";

/**
 * The real routes of the last `npm run build`, as signed-in people get them (tests/routes/real-app.ts).
 * Run with `npm run test:routes`. In CI a step of the `build` job, which has the build already: hence
 * the Chrome that the runner comes with, rather than a browser to download.
 */
export default defineConfig({
  testDir: "./tests/routes",
  testMatch: "*.pw.ts",
  workers: 1,
  use: { trace: "off", ...devices["Desktop Chrome"], channel: "chrome" },
});
