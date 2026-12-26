/** The owner's printable page of one student in one course (app/admin/offerings/…/students/[person]). */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ viewer: "owner@example.com" as string | undefined, loads: 0, held: {} as Record<string, unknown> }));
const ANN = "ann@example.com";
const BOB = "bob@example.com";

class Refused extends Error {}
vi.mock("next/navigation", () => ({
  forbidden: () => {
    throw new Refused("forbidden");
  },
  notFound: () => {
    throw new Refused("not found");
  },
}));
const clerkUsers = vi.hoisted(() => ({ getUserList: vi.fn(async (_q: unknown) => ({ data: [] as unknown[] })) }));
vi.mock("@clerk/nextjs/server", () => ({ clerkClient: async () => ({ users: clerkUsers }) }));
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => state.viewer }));
// The real policy function (tests/rbac-matrix.test.ts has its whole matrix), on these admins.
vi.mock("@/lib/admin-auth", async () => {
  const { canAdminSeeEnrollmentsFromConfig, validateAdminsContent } = await import("@/lib/admins");
  const role = (email: string, r: string, slug: string) => ({ email, assignments: [{ role: r, scope: { type: "offering", slug } }] });
  const config = validateAdminsContent({ admins: [role("owner@example.com", "owner", "basics"), role("editor@example.com", "editor", "basics"), role("viewer@example.com", "viewer", "basics"), role("other-owner@example.com", "owner", "advanced")] });
  return { canAdminSeeEnrollments: (email: string | undefined, slug: string) => canAdminSeeEnrollmentsFromConfig(config, email, slug) };
});
vi.mock("@/lib/content-roots", () => ({ customerOfOffering: () => "acme" }));
vi.mock("@/lib/offerings", async (orig) => ({
  ...(await orig<typeof import("@/lib/offerings")>()),
  loadOffering: () => ({ title: "Investing basics", modules: [{ slug: "m1", title: "Week 1", video: "rec-week-1", lessons: [{ slug: "intro", title: "Introduction" }, { slug: "etfs", title: "Funds" }] }] }),
}));
vi.mock("@/lib/offering-videos", () => ({ loadOfferingVideos: () => ({ "rec-1": { title: "Session 1" } }) }));
vi.mock("@/lib/offering-self-tests", () => ({ unfinishedSelfTests: () => [{ id: "0123456789", title: "Check yourself", questions: 5, page: "intro", pageTitle: "Introduction" }] }));
vi.mock("@/lib/enrollment-records", () => {
  const paid = { paidAt: "2027-01-02T10:00:00.000Z", amount: 48000, currency: "usd", source: "stripe" };
  return {
    loadAllEnrollmentRecords: () => {
      state.loads++;
      return [
        { ...paid, email: "Ann@example.com", offering: "basics", stripeSession: "cs_test_annbasics01", name: "Ann Lee", ...state.held },
        { ...paid, email: "ann@example.com", offering: "advanced", stripeSession: "cs_test_annadvanced1" },
        { ...paid, email: "bob@example.com", offering: "basics", stripeSession: "cs_test_bobbasics01" },
      ];
    },
    loadCreditEnrollments: () => [],
    loadAccountNames: () => [{ email: "gone@example.com", name: "Gus Moved" }],
    loadAccessChanges: () => [{ id: "access-aaaaaaaaaaaa", offering: "basics", email: "ann@example.com", action: "end", at: "2027-05-01T00:00:00.000Z", by: "owner@example.com", source: "platform" }],
  };
});
vi.mock("@/lib/past-students", () => ({ loadPastStudents: () => [] }));
vi.mock("@/lib/roster-load", () => ({
  loadRoster: () => ({
    titles: {},
    rows: [
      { email: "ann@example.com", name: "Ann Lee", offering: "basics", via: ["paid"], status: "closed", refunds: 0, discounts: [], codes: [], members: [{ email: "bob@example.com", relation: "spouse" }], addedAt: "2027-01-02" },
      { email: "bob@example.com", offering: "basics", via: ["household"], status: "active", refunds: 0, discounts: [], codes: [], members: [], householdOf: "ann@example.com" },
      { email: "cat@example.com", offering: "advanced", via: ["paid"], status: "active", refunds: 0, discounts: [], codes: [], members: [] },
    ],
  }),
}));
vi.mock("@/lib/threads", () => ({
  questionsNow: async () => [
    { id: "q1", offering: "basics", topic: "other", page: "intro", email: "ann@example.com", message: "Where is the slide deck?", at: "2027-01-05T08:00:00.000Z", status: "answered" },
    { id: "q2", offering: "basics", topic: "other", email: "bob@example.com", message: "Bob's own question", at: "2027-01-06T08:00:00.000Z", status: "new" },
  ],
  questionRepliesNow: async () => new Map([["q1", [{ id: "r1", parent: "q1", scope: "basics", from: "team", by: "owner@example.com", message: "Below the video.", at: "2027-01-05T09:00:00.000Z" }]]]),
  contactMessagesNow: async () => [{ id: "c1", site: "home", page: "contact", offering: "basics", email: "ann@example.com", verified: false, message: "<b>Refund?</b>", at: "2027-02-01T08:00:00.000Z", status: "new" }],
  contactRepliesNow: async () => new Map(),
}));

import CourseRecordPage, { dynamic, metadata } from "@/app/admin/offerings/[offeringSlug]/students/[person]/page";
import { personId, setCourseLogStoreForTests, upstashCourseLog, type CourseLogStore, type CourseUse } from "@/lib/course-log";
import { patchState, setUserStateStoreForTests, type UserStateRedis } from "@/lib/user-state";
import { FakeUpstash } from "./course-log-redis";

let redis: FakeUpstash;
let store: CourseLogStore;
const at = Date.parse("2027-01-03T14:05:00Z");
const add = (use: CourseUse, minutes: number, email = ANN, course = "basics") => store.record(course, email, use, at + minutes * 60_000);
const render = async (person = personId(ANN), offeringSlug = "basics") => renderToStaticMarkup(await CourseRecordPage({ params: Promise.resolve({ offeringSlug, person }) }));
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

beforeEach(async () => {
  state.viewer = "owner@example.com";
  state.loads = 0;
  state.held = {};
  clerkUsers.getUserList.mockClear();
  redis = new FakeUpstash();
  redis.now = () => at / 1000;
  store = upstashCourseLog(redis.client);
  setCourseLogStoreForTests(store);
  const values = new Map<string, string>();
  const state0: UserStateRedis = {
    hmget: async (key, fields) => fields.map((f) => values.get(`${key} ${f}`) ?? null),
    hmgetMany: async () => [],
    cas: async (key, changes) => (changes.forEach((c) => c.next !== null && values.set(`${key} ${c.field}`, c.next)), true),
    smembers: async () => [],
  };
  setUserStateStoreForTests(state0);
  await patchState({ email: ANN, clerkId: "" }, "selftests", () => ({ basics: { "0123456789": [4, 5, 20_822] }, advanced: { abcdef0123: [1, 9, 20_822] } }));
});
afterEach(() => {
  setCourseLogStoreForTests(undefined);
  setUserStateStoreForTests(undefined);
  vi.restoreAllMocks();
});

describe("who may open a student's course record", () => {
  it.each(["editor@example.com", "viewer@example.com", "other-owner@example.com", "ann@example.com", undefined])("not %s", async (viewer) => {
    state.viewer = viewer;
    await expect(render()).rejects.toThrow("forbidden");
    expect(state.loads).toBe(0);
    expect(redis.commands).toEqual([]);
  });

  it("an owner of the course, for a student of that course only", async () => {
    await expect(render()).resolves.toContain("Course record");
    for (const person of [personId("nobody@example.com"), personId("cat@example.com"), ANN, "../x"]) await expect(render(person)).rejects.toThrow("not found");
    await expect(render(personId(ANN), "../basics")).rejects.toThrow("not found");
    await expect(render(personId(ANN), "advanced")).rejects.toThrow("forbidden");
  });

  it("is never cached or indexed, and its title names nobody", () => {
    expect(dynamic).toBe("force-dynamic");
    expect(metadata).toEqual({ title: "Course record · Admin", robots: { index: false, follow: false } });
  });
});

describe("what the page shows", () => {
  it("payment, access, the timeline with who recorded it, scores and messages; only this person's, only this course's", async () => {
    await add({ kind: "page", page: "intro" }, 0);
    await add({ kind: "page", page: "intro" }, 40);
    await add({ kind: "test", page: "intro", id: "0123456789", score: 4, total: 5 }, 42);
    await add({ kind: "done", page: "intro" }, 43);
    await add({ kind: "video", asset: "rec-1", seconds: 300 }, 50);
    await add({ kind: "video", asset: "rec-week-1", seconds: 40 }, 60);
    await add({ kind: "zoom", page: "etfs" }, 24 * 60);
    await add({ kind: "page", page: "removed-page" }, 24 * 60 + 5);
    await add({ kind: "page", page: "etfs" }, 0, BOB);
    await add({ kind: "page", page: "secret" }, 0, ANN, "advanced");
    const html = await render();
    const t = text(html);
    expect(t).toContain("Ann Lee, ann@example.com");
    expect(t).toContain("$480 on 2027-01-02 10:00");
    expect(t).toContain("cs_test_annbasics01");
    expect(t).toContain("All times on this page are UTC.");
    expect(t).toContain("2027-05-01 00:00: the course team closed access");
    expect(t).toContain("2027-01-03 14:05–14:45 Opened the page “Introduction” , 2 times the site");
    expect(t).toContain("Took the self-test “Check yourself” on the page “Introduction” , 4 of 5 right the site");
    expect(t).toContain("Marked the page “Introduction” as done");
    expect(t).toContain("14:50–14:55 Played the recording “Session 1” , about 5 min the student's browser");
    expect(t).toContain("Played the recording “Week 1” , less than a minute");
    expect(t).toContain("2027-01-04 14:05 Opened the Zoom link of the live session on “Funds” the student's browser");
    expect(t).toContain("Opened the page “removed-page”");
    expect(t).toContain("on 2 days");
    expect(t).toContain("2027-01-04: Check yourself (Introduction), 4 of 5");
    expect(t).toContain("Where is the slide deck?");
    expect(t).toContain("reply of the course team Below the video.");
    expect(t).toContain("the email address was typed in, not verified");
    expect(html).toContain("&lt;b&gt;Refund?&lt;/b&gt;");
    for (const other of ["cs_test_bob", "cs_test_annadvanced", "secret", "Bob&#x27;s own question", "1 of 9", BOB, "owner@example.com"]) expect(html).not.toContain(other);
    expect(html).toMatch(/<button[^>]*print:hidden/);
    // With Redis the saved scores are there: the account isn't asked.
    expect(clerkUsers.getUserList).not.toHaveBeenCalled();
  });

  it("a household member's page doesn't name the payer", async () => {
    const t = text(await render(personId(BOB)));
    expect(t).toContain("a place in another student's household");
    expect(t).not.toContain(ANN);
    expect(t).toContain("Nothing is logged for this person in this course.");
  });

  it("a payment refunded, disputed, or whose dispute was lost says which", async () => {
    const refund = { stripeSession: "cs_test_annbasics01", offering: "basics", refundedAt: "2027-03-05T09:00:00.000Z", amount: 48000, currency: "usd", source: "stripe" };
    state.held = { refund };
    let t = text(await render());
    expect(t).toContain("Refunded $480 on 2027-03-05 09:00");
    expect(t).not.toMatch(/dispute/i);
    state.held = { refund: { ...refund, dispute: "dp_1ann" } };
    t = text(await render());
    expect(t).toContain("Dispute lost $480 on 2027-03-05 09:00");
    expect(t).not.toContain("Refunded");
    state.held = { dispute: { dispute: "dp_1ann", state: "open", at: "2027-03-01T08:00:00.000Z", amount: 20000, currency: "usd" } };
    t = text(await render());
    expect(t).toContain("Paid $480 on 2027-01-02 10:00");
    expect(t).toContain("Payment disputed $200 on 2027-03-01 08:00, not decided yet");
  });

  it("someone who is on no list any more, but has a log", async () => {
    await add({ kind: "page", page: "intro" }, 0, "gone@example.com");
    const t = text(await render(personId("gone@example.com")));
    expect(t).toContain("Opened the page “Introduction”");
    expect(t).toContain("Gus Moved, gone@example.com");
  });

  it("says so when something can't be read, instead of showing an empty record", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    redis.fail = new Error("down");
    expect(text(await render())).toContain("The log couldn't be read just now");
    setCourseLogStoreForTests(null);
    expect(text(await render())).toContain("No log is kept here");
  });

  it("without Redis the self-test scores come from the person's own account", async () => {
    setUserStateStoreForTests(null);
    const account = (email: string, score: number, status = "verified") => ({
      id: `user_${score}`,
      primaryEmailAddress: { emailAddress: email, verification: { status } },
      emailAddresses: [{ emailAddress: email, verification: { status } }],
      privateMetadata: { selftests: { basics: { "0123456789": [score, 5, 20_822] } } },
    });
    clerkUsers.getUserList.mockResolvedValue({ data: [account(ANN, 1, "unverified"), account("other@example.com", 2), account(ANN, 3)] });
    const t = text(await render());
    expect(t).toContain("3 of 5");
    expect(t).not.toMatch(/None saved|[12] of 5/);
    expect(clerkUsers.getUserList).toHaveBeenCalledWith({ emailAddress: [ANN], limit: 10 });

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    clerkUsers.getUserList.mockRejectedValue(new Error("down"));
    const failed = text(await render());
    expect(failed).toContain("The scores couldn't be read just now.");
    expect(failed).not.toContain("None saved");
  });

  it("says that the oldest entries were dropped", async () => {
    await add({ kind: "page", page: "intro" }, 0);
    redis.hashes.get(`ap:log:basics:${personId(ANN)}`)!.set("dropped", "12");
    expect(text(await render())).toContain("12 of its oldest entries were dropped");
  });
});
