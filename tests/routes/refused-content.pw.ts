/**
 * A course and a site whose file is refused (#485), in the real app: its router, layouts and pages. The
 * pages of a refused course call notFound() while the layout above them gives the team the message, so
 * only the router can show which of the two a person gets. tests/content-file-problem.spec.tsx has the
 * cases of the layouts themselves.
 */
import { expect, type Page, test } from "@playwright/test";
import { type RealApp, startRealApp } from "./real-app";

const course = (title: string, more = "") =>
  `title: ${title}\nformat: course\nvisibility: public\nlessons:\n  - { slug: one, title: One, pages: [{ slug: intro, title: Intro }]${more} }\n`;
const site = (title: string, more = "") => `title: ${title}\nvisibility: public\nnavigation: [{ title: Home, page: index }]\n${more}`;
const grant = (name: string, scope: string) => `  - email: ${name}@example.com\n    assignments: [{ role: owner, scope: ${scope} }]\n`;
const COURSE_PROBLEM = "offering.yaml: lessons[0].drafts is not a lesson setting (did you mean draft?)";
const SITE_PROBLEM = "site.yaml: shared_with is not a site setting (did you mean sharedWith?)";

let app: RealApp;
test.beforeAll(async () => {
  app = await startRealApp({
    "config/sources.yaml": "customers:\n  - id: demo\n    sources: [{ self: true }]\n",
    "config/admins.yaml": `admins:\n${grant("owner", "{ type: platform }")}${grant("other", "{ type: offering, slug: good-course }")}`,
    "config/students.yaml": "students:\n  - email: owner@example.com\n    offerings: [good-course, bad-course]\n",
    "content/offerings/good-course/offering.yaml": course("Good course"),
    "content/offerings/good-course/one/intro.mdx": "Hello\n",
    "content/offerings/bad-course/offering.yaml": course("Bad course", ", drafts: true"),
    "content/offerings/bad-course/one/intro.mdx": "Hello\n",
    "content/sites/good-site/site.yaml": site("Good site"),
    "content/sites/good-site/pages/index.mdx": "# Home\n",
    "content/sites/bad-site/site.yaml": site("Bad site", "shared_with: [reader@example.com]\n"),
    "content/sites/bad-site/pages/index.mdx": "# Home\n",
  });
});
test.afterAll(() => app?.stop());

/** A tab of this person's. It reaches the app and nothing else. */
async function tabOf(page: Page, name: string) {
  await page.route((url) => url.origin !== app.url, (route) => route.abort());
  await page.setExtraHTTPHeaders(app.signedInAs(name));
}
/** Goes there as a link does, without loading the page anew. */
const follow = (page: Page, to: string) =>
  page.evaluate((href) => (window as unknown as { next: { router: { push(href: string): void } } }).next.router.push(href), to);
const problem = (page: Page) => page.locator("main [data-content-file-problem]");

const REFUSED = [
  ["/admin/offerings/bad-course", COURSE_PROBLEM],
  ["/admin/offerings/bad-course/outline", COURSE_PROBLEM],
  ["/admin/offerings/bad-course/lessons/intro/edit", COURSE_PROBLEM],
  ["/admin/sites/bad-site", SITE_PROBLEM],
  ["/admin/sites/bad-site/pages/index/edit", SITE_PROBLEM],
] as const;

test("the team gets the message on every page of a refused course or site", async ({ page }) => {
  await tabOf(page, "owner");
  for (const [path, text] of REFUSED) {
    expect((await page.goto(app.url + path))?.status(), path).toBe(200);
    await page.waitForFunction(() => "router" in ((window as unknown as { next?: object }).next ?? {}));
    await expect(problem(page), path).toContainText(text);
    await expect(page.getByText("Page not found"), path).toHaveCount(0);
  }
});

test("and when they come from another page of the admin, whose lists have it too", async ({ page }) => {
  await tabOf(page, "owner");
  for (const [list, good, bad, text] of [
    ["/admin/offerings", "Good course", "/admin/offerings/bad-course", COURSE_PROBLEM],
    ["/admin/sites", "Good site", "/admin/sites/bad-site", SITE_PROBLEM],
  ] as const) {
    expect((await page.goto(app.url + list))?.status()).toBe(200);
    await expect(problem(page)).toContainText(text);
    await expect(page.getByText(good, { exact: true })).toBeVisible();
    await page.evaluate(() => ((window as unknown as { sameTab: boolean }).sameTab = true));
    await follow(page, bad);
    await page.waitForURL(app.url + bad);
    await expect(problem(page)).toContainText(text);
    await expect(page.getByText("Page not found")).toHaveCount(0);
    await follow(page, bad.replace("bad-", "good-"));
    await expect(page.getByRole("heading", { level: 1, name: good })).toBeVisible();
    await expect(problem(page)).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { sameTab?: boolean }).sameTab), "the page was never loaded anew").toBe(true);
  }
});

test("anyone else gets no message, in what they see or in the rest of the answer", async ({ request }) => {
  const get = (path: string, name?: string) => request.get(app.url + path, { maxRedirects: 0, headers: name ? app.signedInAs(name) : {} });
  for (const [path] of REFUSED) {
    // One runs another course; the other is only signed in.
    for (const name of ["other", "nobody"]) {
      const answer = await get(path, name);
      expect(answer.status(), `${name} ${path}`).toBe(403);
      expect(await answer.text(), `${name} ${path}`).not.toMatch(/is not a (lesson|site) setting|content-file-problem/);
    }
    const signedOut = await get(path);
    expect(signedOut.status(), path).toBe(307);
    expect(signedOut.headers().location, path).toContain("/sign-in?");
  }
});

test("the other pages work", async ({ page, request }) => {
  await tabOf(page, "other");
  expect((await page.goto(`${app.url}/admin/offerings/good-course`))?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Good course" })).toBeVisible();
  const owner = { headers: app.signedInAs("owner") };
  expect((await request.get(`${app.url}/admin/offerings/good-course/lessons/none/edit`, owner)).status()).toBe(404);
  // The owner is enrolled in both courses.
  const dashboard = await request.get(`${app.url}/dashboard`, owner);
  expect(dashboard.status()).toBe(200);
  const html = await dashboard.text();
  expect(html).toContain('href="/offerings/good-course"');
  expect(html).not.toContain("bad-course");
});
