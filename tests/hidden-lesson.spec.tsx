/**
 * Lessons and pages the admin's outline editor adds are hidden (`draft: true`) until an owner opens
 * them: a student can't see them, or learn that they exist, anywhere in the course. Then they are
 * opened, to show that each check looks at the right place.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ canEdit: false }));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<object>()), usePathname: () => "/offerings/c" }));
vi.mock("@/components/course/CourseUserMenu", () => ({ CourseUserMenu: () => null }));
vi.mock("@/lib/authz", async () => {
  const { offeringForViewer } = await import("@/lib/offering-release");
  const { loadOffering } = await import("@/lib/offerings");
  return {
    getCurrentUserEmail: async () => "student@example.com",
    requireOfferingAccess: async () => undefined,
    mayViewOffering: async () => true,
    hasPaidAccessGrant: async () => false,
    loadOfferingForViewer: async (slug: string) => ({ offering: offeringForViewer(loadOffering(slug), { showUnreleased: state.canEdit }), canEdit: state.canEdit }),
  };
});

import SearchPage from "@/app/offerings/[offeringSlug]/search/page";
import { CourseSidebar } from "@/components/course/CourseSidebar";
import { loadOutline, planOutline } from "@/lib/admin-outline";
import { loadOfferingForViewer } from "@/lib/authz";
import { resumeLinks } from "@/lib/last-page";
import { viewerLesson } from "@/lib/lesson-access";
import { offeringCalendar } from "@/lib/live-sessions-load";
import { modulesForLanding } from "@/lib/offering-release";
import { unfinishedSelfTests } from "@/lib/offering-self-tests";
import { getLessonNeighbors, getOrderedLessons, loadOffering } from "@/lib/offerings";
import { parseOutline, type OutlineLesson } from "@/lib/outline";
import { writeContentChanges } from "@/lib/drafts/content-changes";
import { offeringProgress } from "@/lib/progress";
import { remindersDue } from "@/lib/session-reminders";

const cwd = process.cwd();
let dir: string;
const put = (file: string, body: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), body);
};
const save = (change: (o: OutlineLesson[]) => void) => {
  const { outline, hash } = loadOutline("c");
  change(outline);
  const plan = planOutline("c", parseOutline(outline)!, hash);
  expect(plan.ok ? null : plan.error).toBeNull();
  if (plan.ok) expect(writeContentChanges(path.join(dir, "content/offerings/c"), plan.changes)).toEqual({ ok: true });
};
const AT = "2099-05-01T09:00:00-07:00";
const DAY_BEFORE = Date.parse(AT) - 24 * 3600_000;

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hidden-lesson-")));
  put("config/sources.yaml", "customers:\n  - id: demo\n    sources: [{self: true}]\n");
  put(
    "content/offerings/c/offering.yaml",
    `title: C\nformat: course\nvisibility: public\nmodules:\n  - slug: m1\n    title: M1\n    live: { at: "${AT}" }\n    lessons:\n      - { slug: a, title: A }\n      - { slug: b, title: B }\n`
  );
  for (const p of ["a", "b"]) put(`content/offerings/c/m1/${p}.mdx`, "Hello.\n");
  process.chdir(dir);
  save((o) => {
    // First in its lesson, and between two pages of the course: where a hidden page would show most.
    o[0]!.pages.unshift({ slug: "secret-first", title: "Secret first", hidden: true, isNew: true });
    o[0]!.pages.splice(2, 0, { slug: "secret-middle", title: "Secret middle", hidden: true, isNew: true });
    o.unshift({ slug: "secret-lesson", title: "Secret lesson", hidden: true, isNew: true, pages: [{ slug: "secret-overview", title: "Secret overview", hidden: false, isNew: true }] });
  });
  // With text and a self-test in it, as an author would leave it before opening.
  for (const f of ["secret-lesson/secret-overview", "m1/secret-first", "m1/secret-middle"]) {
    put(`content/offerings/c/${f}.mdx`, `Secret words.\n\n\`\`\`selftest\ntitle: Secret test ${f}\nquestions:\n  - question: 2 + 2?\n    answer: 4\n    explanation: ${f}\n\`\`\`\n`);
  }
});
afterAll(() => {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Every place a student could meet a hidden page: whether it shows there. */
async function places() {
  const { offering } = await loadOfferingForViewer("c");
  const names = (v: unknown) => /secret/i.test(typeof v === "string" ? v : JSON.stringify(v) ?? "");
  const search = await SearchPage({ params: Promise.resolve({ offeringSlug: "c" }), searchParams: Promise.resolve({ q: "words" }) });
  const lessons = getOrderedLessons(offering);
  const all = { c: ["a", "b", "secret-first", "secret-middle", "secret-overview"] };
  return {
    addresses: (await Promise.all(["secret-first", "secret-middle", "secret-overview"].map((p) => viewerLesson("c", p)))).some((hit) => hit !== null),
    "sidebar and outline": names(renderToStaticMarkup(<CourseSidebar courseSlug="c" course={offering} />)),
    "data sent to the browser": names(offering),
    "previous and next": names([getLessonNeighbors(offering, "a"), getLessonNeighbors(offering, "b")]),
    search: names(renderToStaticMarkup(search)),
    "progress total": offeringProgress(all, "c", lessons.map((l) => l.lessonSlug)).total,
    continue: names(resumeLinks(lessons, new Set(["a"]), "secret-first")),
    "unfinished self-tests": names(unfinishedSelfTests("c", offering, {})),
    "public syllabus": names(modulesForLanding(loadOffering("c"))),
    calendar: names(offeringCalendar("c", "https://x.test")),
    "session reminder": names(remindersDue([{ slug: "c", title: "C", liveReminders: true, modules: loadOffering("c").modules }], DAY_BEFORE)),
  };
}

describe("lessons and pages added in the admin", () => {
  it("are nowhere for students until an owner opens them; the team sees them, marked", async () => {
    expect(await places()).toEqual({
      addresses: false,
      "sidebar and outline": false,
      "data sent to the browser": false,
      "previous and next": false,
      search: false,
      "progress total": 2,
      continue: false,
      "unfinished self-tests": false,
      "public syllabus": false,
      calendar: false,
      "session reminder": false,
    });

    state.canEdit = true;
    const team = await loadOfferingForViewer("c");
    expect(getOrderedLessons(team.offering)).toHaveLength(5);
    expect(renderToStaticMarkup(<CourseSidebar courseSlug="c" course={team.offering} />)).toMatch(/Secret first[^]*?Draft/);
    state.canEdit = false;

    save((o) => {
      for (const l of o) for (const row of [l, ...l.pages]) row.hidden = false;
    });
    expect(await places()).toEqual({
      addresses: true,
      "sidebar and outline": true,
      "data sent to the browser": true,
      "previous and next": true,
      search: true,
      "progress total": 5,
      continue: true,
      "unfinished self-tests": true,
      "public syllabus": true,
      calendar: true,
      "session reminder": true,
    });
  });
});
