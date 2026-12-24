/**
 * Renewing a signed Bunny link from an open lesson page (POST /api/video-link, lib/video-link-renew.ts):
 * the server re-checks sign-in, access, the lesson, that the video is one that lesson page renders,
 * the customer's libraries and the recordings date, and resolves the library and video itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "crypto";

const VIDEO = "0f1e2d3c-4b5a-6978-8a9b-acbdcedf0123";
const OTHER_VIDEO = "11111111-2222-3333-4444-555555555555";

const state = vi.hoisted(() => ({
  userId: null as string | null,
  email: undefined as string | undefined,
  canView: true,
  canEdit: false,
  live: false,
  today: "2027-05-01",
}));

// The lesson files ("<module>/<page>"); "live" is a module's live.mdx.
const SOURCES: Record<string, string> = {
  "m1/lesson-1": "# Lesson 1\n\nThe recording is above.\n",
  "m1/lesson-2": [
    "# Lesson 2",
    '<VideoPlayer assetId="rec-1" />',
    "Also: <VideoPlayer assetId=\"rec-open\" />",
    '<VideoPlayer assetId="rec-other-library" />',
    '<VideoPlayer assetId="intro" />',
    "Not a player: assetId=\"rec-draft\"",
    // Stripped by the page's HTML allowlist, so not rendered.
    '<template><VideoPlayer assetId="rec-hidden" /></template>',
  ].join("\n\n"),
  "m1/lesson-3": '<VideoPlayer assetId="rec-draft" />\n',
  "m1/live": 'Watch this first:\n\n<VideoPlayer assetId="rec-live" />\n',
  "m2/lesson-5": '<VideoPlayer assetId="rec-scheduled" />\n',
};

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/authz", async () => {
  const { validateOfferingContent } = await import("@/lib/offerings");
  const { offeringForViewer } = await import("@/lib/offering-release");
  const offering = validateOfferingContent({
    title: "Course A",
    format: "course",
    endDate: "2027-04-26",
    access: { recordings: "1 month", from: "end" },
    modules: [
      {
        slug: "m1",
        title: "Module 1",
        video: "rec-module",
        lessons: [
          { slug: "lesson-1", title: "Lesson 1" },
          { slug: "lesson-2", title: "Lesson 2" },
          { slug: "lesson-3", title: "Lesson 3", draft: true },
        ],
      },
      { slug: "m2", title: "Module 2", opensAt: "2099-01-01T00:00:00Z", lessons: [{ slug: "lesson-5", title: "Lesson 5" }] },
    ],
  });
  return {
    getCurrentUserEmail: async () => state.email,
    canViewOffering: async (_email: string | undefined, slug: string) => state.canView && slug === "course-a",
    hasPaidAccessGrant: async () => false,
    loadOfferingForViewer: async (slug: string) => {
      if (slug !== "course-a") throw new Error("missing");
      return { offering: offeringForViewer(offering, { showUnreleased: state.canEdit }), canEdit: state.canEdit };
    },
  };
});
vi.mock("@/lib/offerings", async (orig) => ({
  ...(await orig<typeof import("@/lib/offerings")>()),
  loadLessonSource: (_offering: string, moduleSlug: string, page: string) => {
    const s = SOURCES[`${moduleSlug}/${page}`];
    if (s === undefined) throw new Error("Lesson file missing");
    return s;
  },
}));
vi.mock("@/lib/live-sessions-load", () => ({
  currentLiveSession: (_offering: string, moduleSlug: string) => (state.live && moduleSlug === "m1" ? { live: {}, state: "upcoming" } : null),
}));
vi.mock("@/lib/content-roots", async (orig) => ({
  ...(await orig<typeof import("@/lib/content-roots")>()),
  customerOfOffering: (slug: string) => (slug === "course-a" ? "acme" : null),
}));
vi.mock("@/lib/offering-videos", async (orig) => ({
  ...(await orig<typeof import("@/lib/offering-videos")>()),
  loadOfferingVideos: (slug: string) => {
    if (slug !== "course-a") throw new Error("missing");
    const bunny = (videoId: string) => ({ provider: "bunny", libraryId: "111", videoId });
    return {
      "rec-1": { ...bunny(VIDEO), title: "Recording 1" },
      "rec-module": bunny(VIDEO),
      "rec-live": bunny(VIDEO),
      "rec-draft": bunny(OTHER_VIDEO),
      "rec-scheduled": bunny(OTHER_VIDEO),
      "rec-unused": bunny(OTHER_VIDEO),
      "rec-hidden": bunny(OTHER_VIDEO),
      "rec-other-library": { provider: "bunny", libraryId: "222", videoId: OTHER_VIDEO },
      "rec-open": { ...bunny(OTHER_VIDEO), limited: false },
      intro: { provider: "youtube", videoId: "dQw4w9WgXcQ" },
    };
  },
}));
vi.mock("@/lib/sources", async (orig) => ({
  ...(await orig<typeof import("@/lib/sources")>()),
  bunnyLibraryOwner: (libraryId: string) => (libraryId === "111" ? "acme" : libraryId === "222" ? "someone-else" : null),
}));
vi.mock("@/lib/students", async (orig) => {
  const real = await orig<typeof import("@/lib/students")>();
  return {
    ...real,
    todayUtc: () => state.today,
    loadStudentsForCustomer: () =>
      real.validateStudentsContent({ students: [{ email: "student@example.com", offerings: ["course-a"] }] }),
  };
});

import { NextRequest } from "next/server";
import { POST } from "@/app/api/video-link/route";
import { renewVideoLink } from "@/lib/video-link-renew";
import { SLUG_MAX_LENGTH } from "@/lib/slug";
import { localExpiryMs, renewalPlan, VIDEO_LINK_MESSAGES, withStartTime } from "@/lib/video-link";
import { videoAssetIdsInSource } from "@/lib/mdx-video-assets";
import { lessonRehypePlugins, lessonRemarkPlugins } from "@/lib/mdx-lesson-compile";
import type { PluggableList } from "unified";

const KEY = "test-key-not-a-secret";
const ask = async (over: Partial<{ offering: string; lesson: string; assetId: string }> = {}) =>
  (await renewVideoLink({ offering: "course-a", lesson: "lesson-2", assetId: "rec-1", ...over })).result;
const refused = (message: string) => ({ ok: false, message });

beforeEach(() => {
  state.userId = "user_1";
  state.email = "student@example.com";
  state.canView = true;
  state.canEdit = false;
  state.live = false;
  // Recordings are open until 2027-05-26 (endDate + 1 month).
  state.today = "2027-05-01";
  vi.stubEnv("BUNNY_STREAM_TOKEN_KEY", KEY);
  vi.stubEnv("BUNNY_STREAM_TOKEN_TTL_SECONDS", "3600");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("renewVideoLink", () => {
  it("allowed: a fresh signed link for the videos.yaml row, resolved on the server", async () => {
    const before = Math.floor(Date.now() / 1000);
    const r = await ask();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const url = new URL(r.src);
    expect(url.origin + url.pathname).toBe(`https://player.mediadelivery.net/embed/111/${VIDEO}`);
    expect(r.expires).toBeGreaterThanOrEqual(before + 3600);
    expect(url.searchParams.get("expires")).toBe(String(r.expires));
    expect(url.searchParams.get("token")).toBe(createHash("sha256").update(`${KEY}${VIDEO}${r.expires}`).digest("hex"));
    expect(typeof r.serverNowMs).toBe("number");
  });

  it("not signed in", async () => {
    state.userId = null;
    expect(await renewVideoLink({ offering: "course-a", lesson: "lesson-2", assetId: "rec-1" })).toEqual({ status: 401, result: refused(VIDEO_LINK_MESSAGES.signedOut) });
  });

  it("not enrolled (or no longer)", async () => {
    state.canView = false;
    expect(await ask()).toEqual(refused(VIDEO_LINK_MESSAGES.forbidden));
  });

  it("lesson not open for this viewer, or unknown", async () => {
    expect(await ask({ lesson: "lesson-3", assetId: "rec-draft" })).toEqual(refused(VIDEO_LINK_MESSAGES.notFound));
    expect(await ask({ lesson: "lesson-5", assetId: "rec-scheduled" })).toEqual(refused(VIDEO_LINK_MESSAGES.notFound));
    expect(await ask({ lesson: "no-such-lesson" })).toEqual(refused(VIDEO_LINK_MESSAGES.notFound));
    // An editor sees the draft and scheduled pages, so the videos on them renew.
    state.canEdit = true;
    expect((await ask({ lesson: "lesson-3", assetId: "rec-draft" })).ok).toBe(true);
    expect((await ask({ lesson: "lesson-5", assetId: "rec-scheduled" })).ok).toBe(true);
  });

  it("a released lesson can't sign a video that only a draft or scheduled lesson shows", async () => {
    for (const assetId of ["rec-draft", "rec-scheduled", "rec-unused", "rec-module", "rec-live", "rec-hidden"]) {
      expect(await ask({ assetId })).toEqual(refused(VIDEO_LINK_MESSAGES.notFound));
    }
    // Not for an editor either: the video isn't on this page.
    state.canEdit = true;
    expect(await ask({ assetId: "rec-draft" })).toEqual(refused(VIDEO_LINK_MESSAGES.notFound));
  });

  it("the module's recording on its first page; live.mdx videos while the live session leads it", async () => {
    expect((await ask({ lesson: "lesson-1", assetId: "rec-module" })).ok).toBe(true);
    expect(await ask({ lesson: "lesson-1", assetId: "rec-1" })).toEqual(refused(VIDEO_LINK_MESSAGES.notFound));
    expect(await ask({ lesson: "lesson-1", assetId: "rec-live" })).toEqual(refused(VIDEO_LINK_MESSAGES.notFound));
    state.live = true;
    expect((await ask({ lesson: "lesson-1", assetId: "rec-live" })).ok).toBe(true);
    // live.mdx shows on the first page only.
    expect(await ask({ lesson: "lesson-2", assetId: "rec-live" })).toEqual(refused(VIDEO_LINK_MESSAGES.notFound));
  });

  it("video not in that offering's videos.yaml, or not a Bunny video", async () => {
    for (const assetId of ["no-such-asset", "intro", "__proto__", "constructor", "", VIDEO]) {
      expect(await ask({ assetId })).toEqual(refused(VIDEO_LINK_MESSAGES.notFound));
    }
    // Another offering is checked as a whole (here: no access to it).
    expect(await ask({ offering: "course-b" })).toEqual(refused(VIDEO_LINK_MESSAGES.forbidden));
    // Bad shapes never reach the checks.
    expect((await renewVideoLink({ offering: "../x", lesson: "lesson-2", assetId: "rec-1" })).result).toEqual(refused(VIDEO_LINK_MESSAGES.notFound));
    expect((await renewVideoLink(null)).status).toBe(400);
  });

  it("library not in the offering customer's bunnyLibraries", async () => {
    expect(await ask({ assetId: "rec-other-library" })).toEqual(refused(VIDEO_LINK_MESSAGES.unavailable));
  });

  it("no signing key: nothing to renew", async () => {
    vi.stubEnv("BUNNY_STREAM_TOKEN_KEY", "");
    expect(await ask()).toEqual(refused(VIDEO_LINK_MESSAGES.unavailable));
  });

  it("recordings date passed: the same message the page shows; videos that aren't limited still renew", async () => {
    state.today = "2027-05-27";
    expect(await ask()).toEqual(refused("This recording was available until May 26, 2027."));
    expect((await ask({ assetId: "rec-open" })).ok).toBe(true);
    // Owners and editors are never limited.
    state.canEdit = true;
    expect((await ask()).ok).toBe(true);
  });
});

describe("videoAssetIdsInSource: the players the page renders, after its own plugins", () => {
  const ids = async (source: string) =>
    [...(await videoAssetIdsInSource(source, { remark: [...lessonRemarkPlugins()] as PluggableList, rehype: [...lessonRehypePlugins()] as PluggableList }))].sort();

  it("counts players anywhere the page keeps them", async () => {
    const source = [
      '<VideoPlayer assetId="a" />',
      'Inline <VideoPlayer assetId=" b " /> too.',
      '<div><details><summary>More</summary><VideoPlayer assetId="c" /></details></div>',
      ":::tip\n<VideoPlayer assetId=\"d\" />\n:::",
      "> <VideoPlayer assetId=\"e\" />",
    ].join("\n\n");
    expect(await ids(source)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("skips players inside HTML the allowlist removes, expressions, code and other components' props", async () => {
    const source = [
      '<template><VideoPlayer assetId="t" /></template>',
      '<form><VideoPlayer assetId="f" /></form>',
      '<iframe><VideoPlayer assetId="i" /></iframe>',
      '<motion.div><VideoPlayer assetId="m" /></motion.div>',
      "<VideoPlayer assetId={\"x\"} />",
      '```mdx\n<VideoPlayer assetId="code" />\n```',
      '`<VideoPlayer assetId="inline-code" />`',
      '<Quiz assetId="q" />',
    ].join("\n\n");
    expect(await ids(source)).toEqual([]);
  });

  it("a page that doesn't compile renders no player", async () => {
    expect(await ids('<VideoPlayer assetId="a" />\n\n<div>')).toEqual([]);
  });
});

describe("POST /api/video-link", () => {
  const post = (body: string, headers: Record<string, string> = {}) =>
    POST(new NextRequest("https://site.test/api/video-link", { method: "POST", body, headers: { origin: "https://site.test", "content-type": "application/json", ...headers } }));
  const json = JSON.stringify({ offering: "course-a", lesson: "lesson-2", assetId: "rec-1" });

  it("answers same-origin JSON requests, never cached", async () => {
    const res = await post(json, { "sec-fetch-site": "same-origin" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await res.json()).ok).toBe(true);
  });

  it("signed out: a JSON answer the player shows (the route is outside the middleware's protected paths)", async () => {
    state.userId = null;
    const res = await post(json);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(refused(VIDEO_LINK_MESSAGES.signedOut));
  });

  it("refuses other origins, cross-site fetches and non-JSON bodies", async () => {
    expect((await post(json, { origin: "https://evil.example.com" })).status).toBe(403);
    expect((await post(json, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post(json, { "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await post(json, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post("offering=course-a", { "content-type": "application/x-www-form-urlencoded" })).status).toBe(415);
    expect((await post("{not json")).status).toBe(400);
  });

  it("room for the longest names, and no more, whatever size the request names", async () => {
    const name = "a".repeat(SLUG_MAX_LENGTH);
    const longest = JSON.stringify({ offering: name, lesson: name, assetId: name });
    expect((await post(longest)).status).toBe(403); // read, and refused as an offering they don't have
    const over = JSON.stringify({ offering: "course-a", lesson: "lesson-2", assetId: "rec-1", more: "x".repeat(4 * 1024) });
    expect((await post(over)).status).toBe(413);
    expect((await post(over, { "content-length": "10" })).status).toBe(413);
    expect((await post(json, { "content-length": String(1024 * 1024) })).status).toBe(413);
    // The same for someone who is signed out.
    state.userId = null;
    expect((await post(over)).status).toBe(413);
  });
});

describe("renewal timing (lib/video-link.ts)", () => {
  it("renews 10 min or 10% before expiry, whichever is larger, but at most half the TTL", () => {
    expect(renewalPlan(6 * 3600)).toEqual({ lead: 2160, margin: 60, minGap: 30 });
    expect(renewalPlan(3600)).toEqual({ lead: 600, margin: 60, minGap: 30 });
    expect(renewalPlan(120)).toEqual({ lead: 60, margin: 6, minGap: 30 });
    expect(renewalPlan(60)).toEqual({ lead: 30, margin: 5, minGap: 30 });
  });

  it("counts the server's time left from this browser's now, whatever its clock says", () => {
    const serverNow = 1_000_000_000;
    // Clocks agree (the page took 0.5 s to load).
    expect(localExpiryMs(1_003_600, serverNow, serverNow + 500)).toBe(serverNow + 500 + 3_600_000);
    // This browser's clock is 1 h fast, TTL 1 h: still 1 h left, not already expired.
    expect(localExpiryMs(1_003_600, serverNow, serverNow + 3_600_000)).toBe(serverNow + 7_200_000);
    // ...or 10 min slow.
    expect(localExpiryMs(1_003_600, serverNow, serverNow - 600_000)).toBe(serverNow + 3_000_000);
  });

  it("adds the start time to a resumed link", () => {
    expect(withStartTime("https://player.mediadelivery.net/embed/1/v?token=a&expires=2", 95.7)).toBe("https://player.mediadelivery.net/embed/1/v?token=a&expires=2&t=95");
    expect(withStartTime("https://player.mediadelivery.net/embed/1/v?token=a", 0)).toBe("https://player.mediadelivery.net/embed/1/v?token=a");
  });
});
