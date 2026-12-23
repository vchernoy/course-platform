import { expect, test, type Page } from "@playwright/test";

/**
 * The site's report-only Content-Security-Policy (lib/content-security-policy.ts) against real page
 * parts: anything the policy would block fails the test, before the policy is ever enforced.
 */
const VIDEO_HOSTS = ["iframe.videodelivery.net", "player.mediadelivery.net", "player.vimeo.com", "www.youtube-nocookie.com"];

/** What the policy would have blocked on the page so far. */
async function watchPolicy(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const w = window as unknown as { policyViolations: string[] };
    w.policyViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => w.policyViolations.push(`${e.effectiveDirective} ${e.blockedURI}`));
  });
  return () => page.evaluate(() => (window as unknown as { policyViolations: string[] }).policyViolations);
}

/** Other sites answer with an empty page here: nothing leaves the machine. Returns the hosts asked. */
async function fakeOtherSites(page: Page): Promise<Set<string>> {
  const hosts = new Set<string>();
  await page.route((url) => url.hostname !== "127.0.0.1", async (route) => {
    hosts.add(new URL(route.request().url()).hostname);
    await route.fulfill({ contentType: "text/html", body: "<!doctype html><title>other site</title>" });
  });
  return hosts;
}

for (const path of ["/persist-lists", "/selftest", "/video", "/students"]) {
  test(`the policy allows everything on ${path}`, async ({ page }) => {
    const violations = await watchPolicy(page);
    await fakeOtherSites(page);
    const response = await page.goto(`/csp${path}`);
    expect(response?.headers()["content-security-policy-report-only"]).toContain("default-src 'self'");
    await expect(page.locator("#root > *").first()).toBeVisible();
    expect(await violations()).toEqual([]);
  });
}

test("a calculator still works and the policy allows it", async ({ page }) => {
  const violations = await watchPolicy(page);
  await page.goto("/csp/generated-rows");
  const rows = page.locator(".active-table table tbody tr");
  await expect(rows).toHaveCount(4);
  await page.getByRole("spinbutton", { name: "Years" }).fill("10");
  await expect(rows).toHaveCount(11);
  expect(await violations()).toEqual([]);
});

test("the policy allows a formula and the iframe of every video provider", async ({ page }) => {
  const violations = await watchPolicy(page);
  const hosts = await fakeOtherSites(page);
  // Tall enough for all of them: the iframes load lazily.
  await page.setViewportSize({ width: 400, height: 1600 });
  await page.goto("/csp/embeds");
  await expect(page.locator("iframe")).toHaveCount(4);
  await expect.poll(() => [...hosts].sort()).toEqual(VIDEO_HOSTS);
  await page.evaluate(() => document.fonts.ready);
  expect(await violations()).toEqual([]);
});

test("a source outside the policy is noticed, and not blocked", async ({ page }) => {
  const violations = await watchPolicy(page);
  const hosts = await fakeOtherSites(page);
  await page.goto("/csp/embeds");
  await page.evaluate(() => {
    const frame = document.createElement("iframe");
    frame.src = "https://not-listed.example/";
    document.body.append(frame);
  });
  // Firefox reports the same frame twice.
  await expect.poll(async () => [...new Set(await violations())]).toEqual([expect.stringMatching(/^frame-src https:\/\/not-listed\.example/)]);
  await expect.poll(() => hosts.has("not-listed.example")).toBe(true);
});
