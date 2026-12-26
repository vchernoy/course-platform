/**
 * What gets into the course log and from whom: POST /api/course-log (lib/course-log-report.ts) with
 * its refusals, and the server's own entries (lib/course-log-visit.ts). The store is the in-memory
 * stand-in of tests/course-log-redis.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  userId: "user_1" as string | null,
  email: "student@example.com" as string | undefined,
  canView: true,
  editor: false,
  enrolled: true,
  viewAs: null as string | null,
  live: false,
  headers: {} as Record<string, string>,
  after: [] as (() => Promise<void>)[],
}));

vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => Promise<void>) => void state.after.push(fn) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(state.headers) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/authz", () => ({
  getCurrentUserEmail: async () => state.email,
  canViewOffering: async (_e: string | undefined, slug: string) => state.canView && slug === "course-a",
  canEditOffering: () => state.editor,
  canAccessOffering: () => state.enrolled,
  viewAsFor: async () => state.viewAs,
  loadOfferingForViewer: async () => ({ offering: { modules: [{ slug: "m1", lessons: [{ slug: "lesson-1" }] }] }, canEdit: false }),
}));
vi.mock("@/lib/lesson-access", () => ({
  viewerLesson: async (_o: string, lesson: string) => (lesson === "lesson-1" ? { offering: {}, canEdit: false, lesson: { slug: lesson, moduleSlug: "m1" } } : null),
  lessonLiveSession: () => (state.live ? { live: {}, state: "live" } : null),
}));
vi.mock("@/lib/lesson-videos", () => ({ lessonVideoAssetIds: async () => new Set(["rec-1"]) }));
vi.mock("@/lib/offering-videos", () => ({ loadOfferingVideos: () => ({ "rec-1": {}, "rec-draft": {} }) }));
vi.mock("@/lib/offerings", () => ({ loadOffering: () => ({ modules: [] }), loadLessonSource: () => "" }));
vi.mock("@/lib/progress-store", () => ({ savePageDone: vi.fn(async () => undefined) }));
vi.mock("@/lib/mdx-lesson-compile", () => ({ lessonRemarkPlugins: () => [], prepareLessonMdxSource: (s: string) => s }));
vi.mock("@/lib/mdx-self-test-blocks", () => ({ selfTestsInSource: () => [{ id: "0123456789", questions: 5, title: "Check yourself" }] }));
vi.mock("@/lib/self-test-store", () => ({ saveSelfTestResult: vi.fn(async () => undefined) }));

import { NextRequest } from "next/server";
import { POST } from "@/app/api/course-log/route";
import { logKey, parseCourseLog, personId, setCourseLogStoreForTests, upstashCourseLog } from "@/lib/course-log";
import { REPORTS_PER_MINUTE, resetReportThrottle } from "@/lib/course-log-report";
import { logPageOpened, WRITE_LIMIT_MS } from "@/lib/course-log-visit";
import { setPageDoneAction } from "@/lib/progress-actions";
import { savePageDone } from "@/lib/progress-store";
import { saveSelfTestResultAction } from "@/lib/self-test-actions";
import { saveSelfTestResult } from "@/lib/self-test-store";
import { FakeUpstash } from "./course-log-redis";

let redis: FakeUpstash;
const VIDEO = { offering: "course-a", lesson: "lesson-1", kind: "video", assetId: "rec-1", seconds: 60 };
const ZOOM = { offering: "course-a", lesson: "lesson-1", kind: "zoom" };

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new NextRequest("https://activepress.app/api/course-log", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://activepress.app", "sec-fetch-site": "same-origin", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  ).then((r) => r.status);

/** What the log holds once the response is out: "<kind> <item> <number>". */
async function logged(email = "student@example.com") {
  for (const fn of state.after.splice(0)) await fn();
  const l = parseCourseLog(await upstashCourseLog(redis.client).read(logKey("course-a", personId(email))));
  return l?.entries.map((e) => `${e.kind} ${e.item} ${e.n}`) ?? [];
}

beforeEach(() => {
  Object.assign(state, { userId: "user_1", email: "student@example.com", canView: true, editor: false, enrolled: true, viewAs: null, live: false, headers: {}, after: [] });
  redis = new FakeUpstash();
  setCourseLogStoreForTests(upstashCourseLog(redis.client));
  resetReportThrottle();
  vi.mocked(savePageDone).mockClear();
  vi.mocked(saveSelfTestResult).mockClear();
});
afterEach(() => {
  setCourseLogStoreForTests(undefined);
  vi.restoreAllMocks();
});

describe("POST /api/course-log", () => {
  it("logs minutes of a recording, after the response", async () => {
    expect(await post(VIDEO)).toBe(204);
    expect(redis.commands).toEqual([]);
    expect(await logged()).toEqual(["video rec-1 60"]);
  });

  it("logs the Zoom link only while the page has a live session", async () => {
    expect(await post(ZOOM)).toBe(404);
    state.live = true;
    expect(await post(ZOOM)).toBe(204);
    expect(await logged()).toEqual(["zoom lesson-1 1"]);
  });

  it.each([
    ["another origin", VIDEO, { origin: "https://evil.example" }, 403],
    ["a cross-site request", VIDEO, { "sec-fetch-site": "cross-site" }, 403],
    ["a form", VIDEO, { "content-type": "text/plain" }, 415],
    ["a large body", { ...VIDEO, extra: "x".repeat(1100) }, {}, 413],
    ["no JSON", "{", {}, 400],
    ["an unknown kind", { ...VIDEO, kind: "page" }, {}, 400],
    ["a bad slug", { ...VIDEO, lesson: "../x" }, {}, 400],
    ["no recording", { ...VIDEO, assetId: undefined }, {}, 400],
    ["a fraction of a second", { ...VIDEO, seconds: 1.5 }, {}, 400],
    ["a negative time", { ...VIDEO, seconds: -5 }, {}, 400],
    ["another course", { ...VIDEO, offering: "course-b" }, {}, 403],
    ["a lesson they can't see", { ...VIDEO, lesson: "lesson-9" }, {}, 404],
    ["a recording that isn't on that lesson", { ...VIDEO, assetId: "rec-draft" }, {}, 404],
    ["an unknown recording", { ...VIDEO, assetId: "constructor" }, {}, 404],
  ] as [string, unknown, Record<string, string>, number][])("refuses %s", async (_name, body, headers, status) => {
    expect(await post(body, headers)).toBe(status);
    expect(await logged()).toEqual([]);
  });

  it("refuses someone signed out, or without access", async () => {
    state.userId = null;
    expect(await post(VIDEO)).toBe(401);
    state.userId = "user_1";
    state.canView = false;
    expect(await post(VIDEO)).toBe(403);
    expect(await logged()).toEqual([]);
  });

  it("a claim of hours counts no more than one report may, and repeating it adds nothing", async () => {
    for (let i = 0; i < 5; i++) expect(await post({ ...VIDEO, seconds: 100_000 })).toBe(204);
    const [entry] = await logged();
    expect(Number(entry!.split(" ")[2])).toBeLessThanOrEqual(362);
  });

  it("is throttled per person", async () => {
    for (let i = 0; i < REPORTS_PER_MINUTE; i++) expect(await post(VIDEO)).toBe(204);
    expect(await post(VIDEO)).toBe(429);
    state.userId = "user_2";
    expect(await post(VIDEO)).toBe(204);
  });
});

describe("the site's own entries", () => {
  const open = (over: object = {}) => logPageOpened("course-a", { slug: "lesson-1", title: "One", ...over } as Parameters<typeof logPageOpened>[1]);

  it("an opened page is written after the response, with one command", async () => {
    await open();
    expect(redis.commands).toEqual([]);
    const [write] = state.after.splice(0);
    await write!();
    expect(redis.commands).toEqual(["eval"]);
    expect(await logged()).toEqual(["page lesson-1 1"]);
  });

  it("not a page students can't open yet, nor the render that answers a form or a prefetch", async () => {
    await open({ release: { state: "draft" } });
    for (const h of [{ "next-action": "abc" }, { "content-type": "multipart/form-data; boundary=x" }, { "sec-purpose": "prefetch;prerender" }] as Record<string, string>[]) {
      state.headers = h;
      await open();
    }
    expect(await logged()).toEqual([]);
  });

  it("owners and editors: only when enrolled themselves, and never in view as", async () => {
    state.editor = true;
    state.enrolled = false;
    await open();
    expect(await post(VIDEO)).toBe(204);
    expect(await logged()).toEqual([]);
    state.enrolled = true;
    state.viewAs = "student";
    await open();
    expect(await logged()).toEqual([]);
    state.viewAs = null;
    await open();
    expect(await logged()).toEqual(["page lesson-1 1"]);
  });

  it("a buyer who isn't in the deployed records yet is logged: they may open the course", async () => {
    state.enrolled = false;
    await open();
    expect(await logged()).toEqual(["page lesson-1 1"]);
  });

  it("a page marked done, not one unmarked; only once it is saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const form = (done: string) => {
      const f = new FormData();
      for (const [k, v] of Object.entries({ offering: "course-a", page: "lesson-1", done })) f.set(k, v);
      return f;
    };
    await setPageDoneAction(form("0"));
    vi.mocked(savePageDone).mockRejectedValueOnce(new Error("down"));
    await setPageDoneAction(form("1"));
    expect(await logged()).toEqual([]);
    await setPageDoneAction(form("1"));
    expect(await logged()).toEqual(["done lesson-1 1"]);
  });

  it("a self-test with its score; only once it is saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const test = { offering: "course-a", page: "lesson-1", id: "0123456789", score: 4, total: 5 };
    vi.mocked(saveSelfTestResult).mockRejectedValueOnce(new Error("down"));
    expect(await saveSelfTestResultAction(test)).toBe(false);
    expect(await logged()).toEqual([]);
    expect(await saveSelfTestResultAction(test)).toBe(true);
    expect(await logged()).toEqual(["test lesson-1/0123456789 1"]);
  });

  it("without Redis nothing is logged, and nothing fails", async () => {
    setCourseLogStoreForTests(null);
    await open();
    expect(await post(VIDEO)).toBe(204);
    expect(state.after).toEqual([]);
  });

  it("a failed write reaches nobody, and its log line has no email", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    redis.fail = new Error('ERR max requests limit exceeded, command was: ["eval","…","student@example.com"]');
    await open();
    await expect(Promise.all(state.after.splice(0).map((fn) => fn()))).resolves.toBeDefined();
    expect(error.mock.calls.map((c) => c.join(" "))).toEqual(["[course-log] course-a: page not logged: Error: ERR max requests limit exceeded"]);
  });

  it("a write that hangs is given up after three seconds", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.useFakeTimers();
    try {
      setCourseLogStoreForTests({ ...upstashCourseLog(redis.client), record: () => new Promise(() => undefined) });
      await open();
      let settled = false;
      const done = state.after.splice(0)[0]!().then(() => void (settled = true));
      await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      await done;
      expect(error.mock.calls.map((c) => c.join(" "))).toEqual(["[course-log] course-a: page not logged: Error: no answer within 3 s"]);
      // One in time leaves no timer behind.
      setCourseLogStoreForTests(upstashCourseLog(redis.client));
      await open();
      await state.after.splice(0)[0]!();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  }, 2000);
});
