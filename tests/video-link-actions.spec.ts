/**
 * Renewing a signed Bunny link from an open lesson page (lib/video-link-actions.ts): the server
 * re-checks sign-in, access, the lesson, the offering's videos.yaml, the customer's libraries and
 * the recordings date, and resolves the library and video itself.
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
  today: "2027-05-01",
}));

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
        lessons: [
          { slug: "lesson-1", title: "Lesson 1" },
          { slug: "lesson-2", title: "Lesson 2", draft: true },
        ],
      },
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
vi.mock("@/lib/content-roots", async (orig) => ({
  ...(await orig<typeof import("@/lib/content-roots")>()),
  customerOfOffering: (slug: string) => (slug === "course-a" ? "acme" : null),
}));
vi.mock("@/lib/offering-videos", async (orig) => ({
  ...(await orig<typeof import("@/lib/offering-videos")>()),
  loadOfferingVideos: (slug: string) => {
    if (slug !== "course-a") throw new Error("missing");
    return {
      "rec-1": { provider: "bunny", libraryId: "111", videoId: VIDEO, title: "Recording 1" },
      "rec-other-library": { provider: "bunny", libraryId: "222", videoId: OTHER_VIDEO },
      "rec-open": { provider: "bunny", libraryId: "111", videoId: OTHER_VIDEO, limited: false },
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

import { renewVideoLinkAction } from "@/lib/video-link-actions";
import { localExpiryMs, renewalPlan, VIDEO_LINK_MESSAGES, withStartTime } from "@/lib/video-link";

const KEY = "test-key-not-a-secret";
const ask = (over: Partial<{ offering: string; lesson: string; assetId: string }> = {}) =>
  renewVideoLinkAction({ offering: "course-a", lesson: "lesson-1", assetId: "rec-1", ...over });

beforeEach(() => {
  state.userId = "user_1";
  state.email = "student@example.com";
  state.canView = true;
  state.canEdit = false;
  // Recordings are open until 2027-05-26 (endDate + 1 month).
  state.today = "2027-05-01";
  vi.stubEnv("BUNNY_STREAM_TOKEN_KEY", KEY);
  vi.stubEnv("BUNNY_STREAM_TOKEN_TTL_SECONDS", "3600");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("renewVideoLinkAction", () => {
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
    expect(await ask()).toEqual({ ok: false, message: VIDEO_LINK_MESSAGES.signedOut });
  });

  it("not enrolled (or no longer)", async () => {
    state.canView = false;
    expect(await ask()).toEqual({ ok: false, message: VIDEO_LINK_MESSAGES.forbidden });
  });

  it("lesson not open for this viewer, or unknown", async () => {
    expect(await ask({ lesson: "lesson-2" })).toEqual({ ok: false, message: VIDEO_LINK_MESSAGES.notFound });
    expect(await ask({ lesson: "no-such-lesson" })).toEqual({ ok: false, message: VIDEO_LINK_MESSAGES.notFound });
    // An editor sees the draft page, so the video on it renews.
    state.canEdit = true;
    expect((await ask({ lesson: "lesson-2" })).ok).toBe(true);
  });

  it("video not in that offering's videos.yaml, or not a Bunny video", async () => {
    for (const assetId of ["no-such-asset", "intro", "__proto__", "constructor", "", VIDEO]) {
      expect(await ask({ assetId })).toEqual({ ok: false, message: VIDEO_LINK_MESSAGES.notFound });
    }
    // Another offering is checked as a whole (here: no access to it).
    expect(await ask({ offering: "course-b" })).toEqual({ ok: false, message: VIDEO_LINK_MESSAGES.forbidden });
    // Bad shapes never reach the checks.
    expect(await renewVideoLinkAction({ offering: "../x", lesson: "lesson-1", assetId: "rec-1" })).toEqual({ ok: false, message: VIDEO_LINK_MESSAGES.notFound });
    expect(await renewVideoLinkAction(undefined as never)).toEqual({ ok: false, message: VIDEO_LINK_MESSAGES.notFound });
  });

  it("library not in the offering customer's bunnyLibraries", async () => {
    expect(await ask({ assetId: "rec-other-library" })).toEqual({ ok: false, message: VIDEO_LINK_MESSAGES.unavailable });
  });

  it("no signing key: nothing to renew", async () => {
    vi.stubEnv("BUNNY_STREAM_TOKEN_KEY", "");
    expect(await ask()).toEqual({ ok: false, message: VIDEO_LINK_MESSAGES.unavailable });
  });

  it("recordings date passed: the same message the page shows; videos that aren't limited still renew", async () => {
    state.today = "2027-05-27";
    expect(await ask()).toEqual({ ok: false, message: "This recording was available until May 26, 2027." });
    expect((await ask({ assetId: "rec-open" })).ok).toBe(true);
    // Owners and editors are never limited.
    state.canEdit = true;
    expect((await ask()).ok).toBe(true);
  });
});

describe("renewal timing (lib/video-link.ts)", () => {
  it("renews 10 min or 10% before expiry, whichever is larger, but at most half the TTL", () => {
    expect(renewalPlan(6 * 3600)).toEqual({ lead: 2160, margin: 60 });
    expect(renewalPlan(3600)).toEqual({ lead: 600, margin: 60 });
    expect(renewalPlan(120)).toEqual({ lead: 60, margin: 6 });
    expect(renewalPlan(60)).toEqual({ lead: 30, margin: 5 });
  });

  it("uses the earlier of the server's expiry and the server-relative one, so a slow clock can't renew late", () => {
    const serverNow = 1_000_000_000;
    // Clocks agree (the page took 0.5 s to load): the absolute expiry.
    expect(localExpiryMs(1_000_100, serverNow, serverNow + 500)).toBe(1_000_100_000);
    // This browser's clock is 10 min behind: the server-relative expiry (on its clock) wins.
    expect(localExpiryMs(1_000_100, serverNow, serverNow - 600_000)).toBe(1_000_100_000 - 600_000);
  });

  it("adds the start time to a resumed link", () => {
    expect(withStartTime("https://player.mediadelivery.net/embed/1/v?token=a&expires=2", 95.7)).toBe("https://player.mediadelivery.net/embed/1/v?token=a&expires=2&t=95");
    expect(withStartTime("https://player.mediadelivery.net/embed/1/v?token=a", 0)).toBe("https://player.mediadelivery.net/embed/1/v?token=a");
  });
});
