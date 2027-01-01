/**
 * The course overview, the Help page and the dashboard as a student gets them (#98, #294): the
 * Telegram and household blocks on both pages, the Help link, "Continue" and the unfinished
 * self-tests. The real page functions run; Clerk, access and the course content are fakes.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const test = (title: string, answer: number) => ["```selftest", `title: ${title}`, "questions:", "  - question: 2 + 2?", `    answer: ${answer}`, "```", ""].join("\n");

const SOURCES: Record<string, string> = {
  "m1/lesson-1": `# One\n\n${test("Check one", 4)}`,
  "m1/lesson-2": `# Two\n\nThe same one again:\n\n${test("Check one", 4)}\n${test("Check two", 5)}`,
  "m1/lesson-3": `# Three\n\n${test("Draft check", 6)}`,
  "m2/lesson-5": `# Five\n\n${test("Scheduled check", 7)}`,
};

const state = vi.hoisted(() => ({
  email: "payer@example.com",
  canEdit: false,
  viewAs: null as string | null,
  metadata: {} as Record<string, unknown>,
  clerkWrites: [] as unknown[],
  after: [] as (() => Promise<void>)[],
  alerts: 0,
  enrolled: ["course-a"],
  refused: [] as string[],
}));

vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => Promise<void>) => void state.after.push(fn) }));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: "user_1" }),
  currentUser: async () => {
    const address = { emailAddress: state.email, verification: { status: "verified" } };
    return { id: "user_1", primaryEmailAddress: address, emailAddresses: [address], privateMetadata: state.metadata };
  },
  clerkClient: async () => ({
    users: { updateUserMetadata: async (id: string, patch: { privateMetadata: unknown }) => void state.clerkWrites.push([id, patch.privateMetadata]) },
  }),
}));
vi.mock("@/lib/alerts", async (orig) => ({ ...(await orig<typeof import("@/lib/alerts")>()), sendAlert: async () => void state.alerts++ }));
vi.mock("@/lib/offerings", async (orig) => {
  const real = await orig<typeof import("@/lib/offerings")>();
  return {
    ...real,
    listOfferingSlugs: () => ["course-a", "course-b"],
    loadOffering: (slug: string) => {
      if (state.refused.includes(slug)) throw new Error("offering.yaml: drafts is not a course setting (did you mean draft?)");
      return real.validateOfferingContent({
        title: "Course A",
        format: "course",
        telegram: { chatId: "-1001234567890" },
        modules: [
          {
            slug: "m1",
            title: "Module 1",
            lessons: [
              { slug: "lesson-1", title: "Lesson one" },
              { slug: "lesson-2", title: "Lesson two" },
              { slug: "lesson-3", title: "Lesson three", draft: true },
            ],
          },
          { slug: "m2", title: "Module 2", opensAt: "2099-01-01T00:00:00Z", lessons: [{ slug: "lesson-5", title: "Lesson five" }] },
        ],
      });
    },
    loadLessonSource: (_offering: string, moduleSlug: string, page: string) => {
      const s = SOURCES[`${moduleSlug}/${page}`];
      if (s === undefined) throw new Error("Lesson file missing");
      return s;
    },
  };
});
vi.mock("@/lib/authz", async () => {
  const { loadOffering } = await import("@/lib/offerings");
  const { offeringForViewer } = await import("@/lib/offering-release");
  return {
    getCurrentUserEmail: async () => state.email,
    requireOfferingAccess: async () => undefined,
    mayViewOffering: async () => true,
    hasPaidAccessGrant: async () => false,
    canEditOfferingNow: async () => state.canEdit,
    // The form's action refuses at its own access check, which is enough to see where it returns.
    canViewOffering: async () => false,
    viewAsFor: async () => state.viewAs,
    loadOfferingForViewer: async (slug: string) => ({ offering: offeringForViewer(loadOffering(slug), { showUnreleased: state.canEdit }), canEdit: state.canEdit }),
  };
});
vi.mock("@/lib/content-roots", async (orig) => ({ ...(await orig<typeof import("@/lib/content-roots")>()), customerOfOffering: () => "acme" }));
vi.mock("@/lib/enrollment-records", async (orig) => ({
  ...(await orig<typeof import("@/lib/enrollment-records")>()),
  loadEnrollmentRecords: () => [{ email: "payer@example.com", offering: "course-a", paidAt: "2027-01-01T00:00:00.000Z", stripeSession: "cs_test_1" }],
  loadHouseholds: () => new Map(),
}));
vi.mock("@/lib/students", async (orig) => ({
  ...(await orig<typeof import("@/lib/students")>()),
  loadStudentsForCustomer: () => ({ students: [] }),
  emailHasOfferingAccess: (_email: string, slug: string) => state.enrolled.includes(slug),
  emailAccessUntil: () => null,
}));
vi.mock("@/lib/recordings", async (orig) => ({ ...(await orig<typeof import("@/lib/recordings")>()), viewerRecordings: () => undefined, emailRecordingsUntil: () => null }));
vi.mock("@/lib/announcements", async (orig) => ({ ...(await orig<typeof import("@/lib/announcements")>()), loadOfferingAnnouncements: () => [] }));
vi.mock("@/lib/listings", () => ({ listedOfferings: async () => [], listedSites: async () => [] }));
vi.mock("@/lib/referral-visit", () => ({ syncReferralsFromCookie: async () => undefined }));
vi.mock("@/lib/threads", () => ({ questionsNow: async () => [], questionRepliesNow: async () => new Map() }));
vi.mock("@/lib/help-actions", () => ({ askQuestionAction: async () => undefined }));
vi.mock("@/lib/reply-actions", () => ({ studentReplyAction: async () => undefined }));
vi.mock("@/components/portal/PortalHeader", () => ({ PortalHeader: () => null }));

import DashboardPage from "@/app/dashboard/page";
import HelpPage from "@/app/offerings/[offeringSlug]/help/page";
import OverviewPage from "@/app/offerings/[offeringSlug]/page";
import { requestHouseholdMemberAction } from "@/lib/household-actions";
import { rememberLastPage } from "@/lib/last-page-visit";
import { selfTestId } from "@/lib/self-test-results";
import { parseSelfTest } from "@/lib/self-test";
import { setUserStateStoreForTests, type UserStateRedis } from "@/lib/user-state";

const params = Promise.resolve({ offeringSlug: "course-a" });
const overview = async (query: { household?: string } = {}) => renderToStaticMarkup(await OverviewPage({ params, searchParams: Promise.resolve(query) }));
const help = async (query: { household?: string } = {}) => renderToStaticMarkup(await HelpPage({ params, searchParams: Promise.resolve(query) }));
const CHECK_ONE = selfTestId(JSON.stringify(parseSelfTest("title: Check one\nquestions:\n  - question: 2 + 2?\n    answer: 4\n")));

beforeEach(() => {
  Object.assign(state, { email: "payer@example.com", canEdit: false, viewAs: null, metadata: {}, clerkWrites: [], after: [], alerts: 0, enrolled: ["course-a"], refused: [] });
  setUserStateStoreForTests(null);
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "test-token");
  vi.stubEnv("TELEGRAM_BOT_USERNAME", "course_test_bot");
  vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "s".repeat(24));
});
afterEach(() => {
  vi.unstubAllEnvs();
  setUserStateStoreForTests(undefined);
});

describe("Telegram and household blocks (#98)", () => {
  it("the payer gets both, on the course page and on the Help page", async () => {
    for (const html of [await overview(), await help()]) {
      expect(html).toContain('href="/offerings/course-a/telegram"');
      expect(html).toContain('id="household"');
    }
  });

  it("someone who didn't pay gets no household block on either page", async () => {
    state.email = "member@example.com";
    for (const html of [await overview(), await help()]) {
      expect(html).toContain("data-telegram-join");
      expect(html).not.toContain('id="household"');
    }
  });

  it("no Telegram block on either page while the bot isn't set up", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    for (const html of [await overview(), await help()]) expect(html).not.toContain("data-telegram-join");
  });

  it("the Help page's form comes back to the Help page and shows the result there", async () => {
    expect(await help()).toContain('name="return" value="help"');
    expect(await overview()).not.toContain('name="return"');
    expect(await help({ household: "sent" })).toContain("Request sent.");

    const send = async (back?: string) => {
      const form = new FormData();
      form.set("offering", "course-a");
      if (back !== undefined) form.set("return", back);
      return requestHouseholdMemberAction(form).then(
        () => "",
        (e: Error) => e.message
      );
    };
    expect(await send("help")).toBe("REDIRECT /offerings/course-a/help?household=error#household");
    // Any other value goes to the course page, as before.
    for (const back of [undefined, "", "students", "//example.com"]) expect(await send(back)).toBe("REDIRECT /offerings/course-a?household=error#household");
  });
});

it("the dashboard links to Help for each course the student can open, and only those", async () => {
  const html = renderToStaticMarkup(await DashboardPage());
  expect(html).toContain('href="/offerings/course-a/help"');
  expect(html).toContain("Course A</span>");
  expect(html).not.toContain("course-b");
});

it.each([["a student", false], ["an owner or editor", true]])("a course with a mistake in its file is left out of the dashboard of %s, and the others stay (#485)", async (_who, canEdit) => {
  Object.assign(state, { canEdit, enrolled: ["course-a", "course-b"] });
  expect(renderToStaticMarkup(await DashboardPage())).toContain('href="/offerings/course-b"');
  state.refused = ["course-b"];
  const html = renderToStaticMarkup(await DashboardPage());
  expect(html).toContain('href="/offerings/course-a"');
  expect(html).not.toContain("course-b");
});

describe("Continue and unfinished self-tests on the course page (#294)", () => {
  it("nothing opened: the first page not done, or the first lesson, as before", async () => {
    expect(await overview()).toContain("Open first lesson");
    state.metadata = { progress: { "course-a": { "lesson-1": 1 } } };
    const html = await overview();
    expect(html).toContain("Continue: Lesson two");
    expect(html).not.toContain("data-next-todo");
  });

  it("the last page opened, with the first page not done next to it", async () => {
    state.metadata = { progress: { "course-a": { "lesson-1": 1 } }, lastPages: { "course-a": "lesson-1" } };
    const html = await overview();
    expect(html).toContain("Continue: Lesson one");
    expect(html).toContain("First page not done yet: Lesson two");
  });

  it("a stored draft, not-yet-open or removed page is never shown or linked to a student", async () => {
    for (const page of ["lesson-3", "lesson-5", "gone"]) {
      state.metadata = { lastPages: { "course-a": page } };
      const html = await overview();
      expect(html).toContain("Open first lesson");
      expect(html).not.toContain(`/offerings/course-a/${page}`);
    }
  });

  it("lists self-tests without a saved score, once each, only on open pages", async () => {
    const html = await overview();
    expect(html).toContain('data-unfinished-selftests="2"');
    expect(html).toContain("Check one: Lesson one");
    expect(html).toContain("Check two: Lesson two");
    expect(html).not.toMatch(/Draft check|Scheduled check/);
    state.metadata = { selftests: { "course-a": { [CHECK_ONE]: [0, 1, 20000] } } };
    const after = await overview();
    expect(after).toContain('data-unfinished-selftests="1"');
    expect(after).not.toContain("Check one");
    // An editor's list has the students' self-tests too.
    state.canEdit = true;
    expect(await overview()).not.toMatch(/Draft check|Scheduled check/);
  });
});

describe("remembering the last page (#294)", () => {
  const open = async (slug: string, extra: object = {}) => {
    await rememberLastPage("course-a", { slug, title: "Lesson", ...extra });
    for (const job of state.after.splice(0)) await job();
  };

  it("writes after the response, and only when the page changed", async () => {
    await rememberLastPage("course-a", { slug: "lesson-1", title: "Lesson" });
    expect(state.clerkWrites).toEqual([]);
    expect(state.after).toHaveLength(1);
    await state.after.splice(0)[0]!();
    expect(state.clerkWrites).toEqual([["user_1", { lastPages: { "course-a": "lesson-1" } }]]);

    state.metadata = { lastPages: { "course-a": "lesson-1" } };
    await rememberLastPage("course-a", { slug: "lesson-1", title: "Lesson" });
    expect(state.after).toHaveLength(0);
  });

  it("not while viewing as a student or visitor, and not for a page students can't open", async () => {
    for (const mode of ["student", "visitor"]) {
      state.viewAs = mode;
      await open("lesson-1");
    }
    state.viewAs = null;
    await open("lesson-3", { release: { state: "draft" } });
    expect(state.clerkWrites).toEqual([]);
  });

  it("a store that can't be written never fails the page, and raises no alert", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store: UserStateRedis = {
      hmget: async (_key, fields) => fields.map(() => null),
      hmgetMany: async (keys) => keys.map(() => []),
      cas: async () => {
        throw new Error("write refused");
      },
      smembers: async () => [],
    };
    setUserStateStoreForTests(store);
    await open("lesson-1");
    expect(log).toHaveBeenCalledWith("[last-page] course-a: Error: write refused");
    expect(state.alerts).toBe(0);
    log.mockRestore();
  });
});
