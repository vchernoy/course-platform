/**
 * A course or site whose file is refused, say for a misspelled key (#485): visitors only see that it
 * isn't there, and its team sees in the admin why, on every page of it and in the lists. The other
 * courses and sites stay as they are.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const viewer = vi.hoisted(() => ({ email: "owner@example.com" }));
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => viewer.email }));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ refresh: () => undefined }) }));

import AdminOfferingsPage from "@/app/admin/offerings/page";
import AdminOfferingLayout from "@/app/admin/offerings/[offeringSlug]/layout";
import AdminLessonDraftEditPage from "@/app/admin/offerings/[offeringSlug]/lessons/[lessonSlug]/edit/page";
import AdminLessonPreviewPage from "@/app/admin/offerings/[offeringSlug]/lessons/[lessonSlug]/preview/page";
import AdminOfferingDetailPage from "@/app/admin/offerings/[offeringSlug]/page";
import AdminSitesPage from "@/app/admin/sites/page";
import AdminSiteLayout from "@/app/admin/sites/[siteSlug]/layout";
import { previewLessonMdxAction } from "@/lib/admin-preview-lesson-action";
import { previewSiteMdxAction } from "@/lib/admin-preview-site-action";
import { contentFileProblem, notLoadedText, refusedContent } from "@/lib/content-file-problem";
import { discardLessonDraftAction, summarizeLessonDraftAction, saveLessonDraftAction } from "@/lib/draft-lesson-actions";
import { discardSitePageDraftAction, saveSitePageDraftAction, summarizeSitePageDraftAction } from "@/lib/draft-site-actions";
import { deployedIndexablePaths } from "@/lib/sitemap";

const cwd = process.cwd();
let dir: string;
const put = (file: string, body: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), body);
};
const course = (title: string, more = "") =>
  `title: ${title}\nformat: course\nvisibility: public\nlessons:\n  - { slug: one, title: One, pages: [{ slug: intro, title: Intro }]${more} }\n`;
const site = (title: string, more = "") => `title: ${title}\nvisibility: public\nnavigation: [{ title: Home, page: index }]\n${more}`;
const COURSE_PROBLEM = "offering.yaml: lessons[0].drafts is not a lesson setting (did you mean draft?)";
const SITE_PROBLEM = "site.yaml: shared_with is not a site setting (did you mean sharedWith?)";

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "content-problem-")));
  put("config/sources.yaml", "customers:\n  - id: demo\n    sources: [{self: true}]\n");
  const grant = (email: string, scope: string) => `  - email: ${email}\n    assignments: [{ role: owner, scope: ${scope} }]\n`;
  put("config/admins.yaml", `admins:\n${grant("owner@example.com", "{ type: platform }")}${grant("other@example.com", "{ type: offering, slug: good-course }")}`);
  put("content/offerings/good-course/offering.yaml", course("Good course"));
  put("content/offerings/bad-course/offering.yaml", course("Bad course", ", drafts: true"));
  for (const [slug, text] of [["good-site", site("Good site")], ["bad-site", site("Bad site", "shared_with: [reader@example.com]\n")]] as const) {
    put(`content/sites/${slug}/site.yaml`, text);
    put(`content/sites/${slug}/pages/index.mdx`, "# Home\n");
  }
  process.chdir(dir);
});
afterAll(() => {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

const as = async <T,>(email: string, run: () => Promise<T>) => {
  const before = viewer.email;
  viewer.email = email;
  try {
    return await run();
  } finally {
    viewer.email = before;
  }
};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const show = async (page: Promise<ReactNode>) => text(renderToStaticMarkup(<>{await page}</>));
const courseLayout = (offeringSlug: string) => show(AdminOfferingLayout({ params: Promise.resolve({ offeringSlug }), children: "the page" }));
const siteLayout = (siteSlug: string) => show(AdminSiteLayout({ params: Promise.resolve({ siteSlug }), children: "the page" }));

it("visitors: a refused course or site isn't there, and the others are", () => {
  const paths = deployedIndexablePaths(Date.now()).join(" ");
  expect(paths).toContain("/p/good-course");
  expect(paths).toContain("good-site");
  expect(paths).not.toMatch(/bad-/);
});

it("the admin's pages of a refused course or site say what is wrong instead of 'not found'", async () => {
  expect(await courseLayout("bad-course")).toContain(COURSE_PROBLEM);
  expect(await courseLayout("bad-course")).not.toContain("the page");
  expect(await siteLayout("bad-site")).toContain(SITE_PROBLEM);
  expect(await siteLayout("bad-site")).not.toContain("the page");
});

it("any other page is left to itself: a good one, one that doesn't exist, one of another team", async () => {
  for (const slug of ["good-course", "no-course", "Bad Slug", ".."]) expect(await courseLayout(slug)).toBe("the page");
  for (const slug of ["good-site", "no-site", "Bad Slug", ".."]) expect(await siteLayout(slug)).toBe("the page");
  await as("other@example.com", async () => {
    expect(await courseLayout("bad-course")).toBe("the page");
    expect(await siteLayout("bad-site")).toBe("the page");
  });
});

it("the lists show a refused course or site with its problem, next to the others", async () => {
  const courses = await show(AdminOfferingsPage());
  expect(courses).toContain(COURSE_PROBLEM);
  expect(courses).toContain("Good course");
  const sites = await show(AdminSitesPage());
  expect(sites).toContain(SITE_PROBLEM);
  expect(sites).toContain("Good site");
  await as("other@example.com", async () => {
    const mine = await show(AdminOfferingsPage());
    expect(mine).toContain("Good course");
    expect(mine).not.toMatch(/bad-course|drafts/);
    expect(await show(AdminSitesPage())).toContain("No sites in scope");
  });
});

it("an action on a refused course or site answers with its problem; on one that isn't there, that it isn't", async () => {
  const course = `This course can't be used now, because its content has a mistake: ${COURSE_PROBLEM}`;
  const site = `This site can't be used now, because its content has a mistake: ${SITE_PROBLEM}`;
  const answers = async (run: Promise<unknown>) => ((await run) as { error: string }).error;
  expect(await answers(previewLessonMdxAction("bad-course", "intro", "Hi"))).toBe(course);
  expect(await answers(saveLessonDraftAction("bad-course", "intro", "Hi"))).toBe(course);
  expect(await answers(discardLessonDraftAction("bad-course", "intro"))).toBe(course);
  expect(await answers(summarizeLessonDraftAction("bad-course", "intro"))).toBe(course);
  expect(await answers(previewSiteMdxAction("bad-site", "index", "Hi"))).toBe(site);
  expect(await answers(saveSitePageDraftAction("bad-site", "index", "Hi"))).toBe(site);
  expect(await answers(discardSitePageDraftAction("bad-site", "index"))).toBe(site);
  expect(await answers(summarizeSitePageDraftAction("bad-site", "index"))).toBe(site);
  expect(notLoadedText("offerings", "no-course")).toBe("Offering not found.");
  expect(notLoadedText("sites", "no-site")).toBe("Site not found.");
});

it("a mistake in videos.yaml or resources.yaml: the course's admin pages open and say what it is", async () => {
  const params = { offeringSlug: "good-course", lessonSlug: "intro" };
  const pages = () => Promise.all([show(AdminOfferingDetailPage({ params: Promise.resolve(params) })), show(AdminLessonPreviewPage({ params: Promise.resolve(params) })), show(AdminLessonDraftEditPage({ params: Promise.resolve(params) }))]);
  put("content/offerings/good-course/one/intro.mdx", "Hello\n");
  for (const page of await pages()) expect(page).not.toContain("No lesson of this course");
  put("content/offerings/good-course/videos.yaml", "videos: { intro: { provider: nope } }\n");
  put("content/offerings/good-course/resources.yaml", "book: [\n");
  for (const page of await pages()) {
    expect(page).toContain("No lesson of this course can be opened by students");
    expect(page).toMatch(/ videos\.yaml: videos\[[^ ]*intro/);
    expect(page).not.toContain("videos.yaml: videos.yaml");
    expect(page).toMatch(/ resources\.yaml: Flow sequence .* at line 2, column 1:/);
  }
  const [overview] = await pages();
  expect(overview!.match(/can’t be read/g)).toHaveLength(2);
  // The address is the course's own secret: the message says where it is, not what it is.
  put("content/offerings/good-course/resources.yaml", "resources: { rec: { type: external, label: L, url: 'zoom.us/rec/abc?pwd=S3cret99' } }\n");
  for (const page of await pages()) {
    expect(page).toContain("external url must be http(s)");
    expect(page).not.toContain("S3cret99");
  }
  for (const file of ["videos.yaml", "resources.yaml", "one"]) fs.rmSync(path.join(dir, "content/offerings/good-course", file), { recursive: true });
});

it("a file that isn't YAML: the message says what and where, and repeats nothing of the file", () => {
  const zoom = (passcode: string) => course("Odd", `, live: { zoom: { passcode: ${passcode} } }`);
  put("content/offerings/odd-course/one/intro.mdx", "Hello\n");
  for (const [text, problem] of [
    [zoom("*s3cret"), "Unresolved alias (the anchor must be set before the alias)"],
    [`${course("Odd")}note: !s3cret! x\n`, "The tag has no suffix at line 6, column 7:"],
    [`${course("Odd")}note: "\\Us3cret99"\n`, "Invalid escape sequence at line 6, column 8:"],
    [`${course("Odd")}note: "\\Us3\n  cret99"\n`, "Invalid escape sequence at line 6, column 8:"],
    [`${course("Odd")}note: |s3cret\n  text\n`, "Block scalar header includes extra characters at line 6, column 8:"],
    [`${course("Odd")}note: {a: b}}s3cret: at line 1, column 1\n`, "Unexpected flow-map-end token in YAML stream at line 6, column 13:"],
  ] as const) {
    put("content/offerings/odd-course/offering.yaml", text);
    expect(contentFileProblem("offerings", "odd-course")).toBe(problem);
  }
  // Where a colon is what the message is about, it stays.
  put("content/offerings/odd-course/offering.yaml", `${course("Odd")}note: { a: b, "c" "d" }\n`);
  expect(contentFileProblem("offerings", "odd-course")).toBe("Missing , or : between flow map items at line 6, column 19:");
  put("content/offerings/odd-course/offering.yaml", zoom('"s3cret'));
  expect(contentFileProblem("offerings", "odd-course")).toMatch(/^[^3]+ at line \d+, column \d+:$/);
  fs.rmSync(path.join(dir, "content/offerings/odd-course"), { recursive: true });
});

it("the message has no email address, no path on the server, and one line", () => {
  expect(contentFileProblem("offerings", "good-course")).toBeNull();
  put("content/sites/odd/site.yaml", site("Odd", '"reader@example.com": 1\n'));
  put("content/sites/odd/pages/index.mdx", "# Home\n");
  expect(contentFileProblem("sites", "odd")).toMatch(/^site\.yaml: there is a key that is not a site setting/);
  put("content/sites/odd/site.yaml", "title: [\nnavigation: []\n");
  expect(contentFileProblem("sites", "odd")).toMatch(/at line \d+, column \d+/);
  expect(contentFileProblem("sites", "odd")).not.toContain("\n");
  put("content/sites/odd/site.yaml", site("Odd"));
  fs.rmSync(path.join(dir, "content/sites/odd/pages/index.mdx"));
  expect(contentFileProblem("sites", "odd")).toContain("content/sites/odd");
  expect(contentFileProblem("sites", "odd")).not.toContain(dir);
  expect(refusedContent("demo").map((p) => p.split(":")[0])).toEqual(["bad-course", "bad-site", "odd"]);
  expect(refusedContent("nobody")).toEqual([]);
});
