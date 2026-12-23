/**
 * The host's denial in Zoom stands (#119), through the lesson page's own path (lib/zoom-join.ts
 * liveForViewer), the refund webhook's and the admin's: a denied student gets a note, not a link;
 * someone the platform itself cancelled (a refund, closed access) gets back in with their access.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeZoom, type Reg } from "./zoom-fake";

const MEETING = "83212345678";
const EMAIL = "pat@mail.net";

const state = vi.hoisted(() => ({
  meta: {} as Record<string, unknown>,
  records: [] as { offering: string; email: string; stripeSession: string }[],
  metaWritesFail: false,
  /** The account's one verified address. */
  verified: "pat@mail.net",
  zoom: null as unknown as { fetch: typeof fetch },
}));

vi.mock("@clerk/nextjs/server", () => {
  const user = () => ({ id: "user_1", firstName: "Pat", lastName: null, privateMetadata: state.meta, primaryEmailAddress: null, emailAddresses: [{ emailAddress: state.verified, verification: { status: "verified" } }] });
  return {
    currentUser: async () => user(),
    clerkClient: async () => ({
      users: {
        getUser: async () => user(),
        getUserList: async () => ({ data: [user()] }),
        updateUserMetadata: async (_id: string, patch: { privateMetadata: unknown }) => {
          if (state.metaWritesFail) throw new Error("account service down");
          const { mergePatch } = await import("@/lib/user-state");
          state.meta = mergePatch(state.meta, patch.privateMetadata) as Record<string, unknown>;
        },
      },
    }),
  };
});
vi.mock("@/lib/redis-env", () => ({ redisFromEnv: () => null, redisCredentials: () => null }));
vi.mock("@/lib/content-roots", async (orig) => ({ ...(await orig<typeof import("@/lib/content-roots")>()), customerOfOffering: () => "acme" }));
// Nobody here has a household (tests/zoom-refund.spec.ts).
vi.mock("@/lib/enrollment-writer", () => ({ readHouseholdEvents: async () => ({ events: [], nextSeq: 1 }) }));
vi.mock("@/lib/enrollment-records", async (orig) => ({ ...(await orig<typeof import("@/lib/enrollment-records")>()), loadAllEnrollmentRecords: () => state.records }));

import { LiveSessionCard } from "@/components/course/LiveSessionCard";
import type { LiveSession } from "@/lib/live-sessions";
import { resetUserStateAlerts, setUserStateStoreForTests } from "@/lib/user-state";
import { clearZoomCache } from "@/lib/zoom";
import { cancelZoomForRefund, liveForViewer, recordZoomClosure, recordZoomPayment, zoomAfterRefund } from "@/lib/zoom-join";

const live = { startMs: Date.parse("2027-03-01T17:00:00Z"), endMs: Date.parse("2027-03-01T19:00:00Z"), topics: [], zoomRegistration: { meetingId: MEETING } } as unknown as LiveSession;
const offering = { modules: [{ live }] };
const open = (slug = "course-a") => liveForViewer(slug, live, { email: EMAIL, isTeam: false });
const reg = (status: Reg["status"], email = EMAIL): Reg => ({ id: "r7", email, join_url: "https://zoom.us/w/1?tk=7", status });

function zoomWith(initial: Reg[], opts: Parameters<typeof fakeZoom>[1] = {}) {
  const z = fakeZoom(initial, { duplicateIs400: true, ...opts });
  state.zoom = z;
  return z;
}
const paid = (session: string) => recordZoomPayment("user_1", "course-a", "paid", session);
const refund = (session: string) => zoomAfterRefund("acme", "course-a", offering, { email: EMAIL, userId: "user_1", stripeSession: session });
const asked = (z: { calls: string[] }) => z.calls.filter((c) => /^(POST|PUT) \/v2/.test(c));

beforeEach(() => {
  clearZoomCache();
  Object.assign(state, { meta: {}, records: [], metaWritesFail: false, verified: EMAIL });
  for (const k of ["ACCOUNT_ID", "CLIENT_ID", "CLIENT_SECRET"]) vi.stubEnv(`ZOOM_${k}_ACME`, "x");
  // The client keeps the fetch it was made with, so this one looks the fake up on each call.
  vi.stubGlobal("fetch", (...a: Parameters<typeof fetch>) => state.zoom.fetch(...a));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("a student's personal Zoom link", () => {
  it("denied by the host (the address in another case): a note, nothing changed in Zoom; approved by the host: the link", async () => {
    const z = zoomWith([reg("denied", "Pat@Mail.NET")]);
    const out = await open();
    expect(out.joinNote).toBe("denied");
    expect(out.live.zoom).toBeUndefined();
    expect(asked(z)).toEqual([]);
    z.regs[0]!.status = "approved";
    expect((await open()).live.zoom?.url).toBe("https://zoom.us/w/1?tk=7");
    expect(asked(z)).toEqual([]);
  });

  it("pending is approved as before; an approved student's link costs no further call", async () => {
    const z = zoomWith([reg("pending")]);
    expect((await open()).live.zoom?.url).toBe("https://zoom.us/w/1?tk=7");
    expect(z.regs[0]!.status).toBe("approved");
    const calls = z.calls.length;
    expect((await open()).live.zoom?.url).toBe("https://zoom.us/w/1?tk=7");
    expect(z.calls.length).toBe(calls);
  });

  it("when the denied list can't be read, the note to try again, and nobody is approved", async () => {
    for (const status of [429, 500]) {
      clearZoomCache();
      const z = zoomWith([reg("denied")], { fail: (c) => (c.endsWith("?denied") ? status : null) });
      expect((await open()).joinNote).toBe("unavailable");
      expect(asked(z)).toEqual([]);
    }
  });

  for (const cancelledAreDenied of [true, false]) {
    it(`refunded, then bought again: approved (Zoom ${cancelledAreDenied ? "lists" : "doesn't list"} cancelled people as denied); a later denial stands`, async () => {
      const z = zoomWith([], { cancelledAreDenied });
      await paid("cs_1");
      expect((await open()).live.zoom).toBeDefined();
      await refund("cs_1");
      expect(z.regs[0]!.status).toBe(cancelledAreDenied ? "denied" : "cancelled");
      expect((await open()).joinNote).toBe("unavailable");
      await paid("cs_2");
      expect((await open()).live.zoom).toBeDefined();
      expect(z.regs.at(-1)!.status).toBe("approved");
      z.regs.at(-1)!.status = "denied";
      expect((await open()).joinNote).toBe("denied");
      expect(z.regs.at(-1)!.status).toBe("denied");
    });
  }

  describe("when Zoom refuses to register a cancelled person again and shows them in no list", () => {
    const opts = { cancelledCantRegister: true };

    it("refunded, then bought again: gets in on the same registration; a later denial stands", async () => {
      const z = zoomWith([], opts);
      await paid("cs_1");
      await open();
      await refund("cs_1");
      expect(z.regs[0]!.status).toBe("cancelled");
      await paid("cs_2");
      expect((await open()).live.zoom?.url).toBe(z.regs[0]!.join_url);
      expect(z.regs.map((r) => r.status)).toEqual(["approved"]);
      z.regs[0]!.status = "denied";
      clearZoomCache();
      expect((await open()).joinNote).toBe("denied");
    });

    it("without a record of cancelling them, nobody is approved", async () => {
      const z = zoomWith([reg("cancelled")], opts);
      expect((await open()).joinNote).toBe("unavailable");
      expect(z.regs[0]!.status).toBe("cancelled");
    });

    it("the host denied them after the refund: stays out", async () => {
      const z = zoomWith([], opts);
      await paid("cs_1");
      await open();
      await refund("cs_1");
      z.regs.push({ ...reg("denied"), id: "r8" });
      await paid("cs_2");
      expect((await open()).joinNote).toBe("denied");
      expect(z.regs.map((r) => r.status)).toEqual(["cancelled", "denied"]);
    });

    it("an account whose own verified address is another one doesn't get the record", async () => {
      const z = zoomWith([reg("approved")], opts);
      state.verified = "someone@else.net";
      await cancelZoomForRefund("acme", "course-a", offering, EMAIL);
      expect(z.regs[0]!.status).toBe("cancelled");
      expect(state.meta).toEqual({});
    });
  });

  it("denied by the host, then refunded and bought again: the denial still stands", async () => {
    const z = zoomWith([reg("denied")], { cancelledAreDenied: true });
    await paid("cs_1");
    await refund("cs_1");
    await paid("cs_2");
    expect((await open()).joinNote).toBe("denied");
    expect(asked(z)).toEqual([]);
  });

  it("access closed by an owner, then given back: approved again, also from another course with the same meeting", async () => {
    for (const slug of ["course-a", "course-b"]) {
      clearZoomCache();
      state.meta = {};
      const z = zoomWith([reg("approved")], { cancelledAreDenied: true });
      await recordZoomClosure(EMAIL, "course-a", true);
      await cancelZoomForRefund("acme", "course-a", offering, EMAIL);
      expect(z.regs[0]!.status).toBe("denied");
      await recordZoomClosure(EMAIL, "course-a", false);
      expect((await open(slug)).live.zoom).toBeDefined();
      z.regs[0]!.status = "denied";
      clearZoomCache(); // the link just given is otherwise shown for up to 10 minutes
      expect((await open(slug)).joinNote).toBe("denied");
    }
  });

  it("a closure that can't be marked tells the owner what that means, not that a student's save failed", async () => {
    resetUserStateAlerts();
    setUserStateStoreForTests({ hmget: async (_key, fields) => fields.map(() => null), hmgetMany: async () => [], cas: async () => Promise.reject(new Error("redis down")), smembers: async () => [] });
    try {
      await expect(recordZoomClosure(EMAIL, "course-a", true)).rejects.toThrow("redis down");
    } finally {
      setUserStateStoreForTests(undefined);
      resetUserStateAlerts();
    }
    const alerts = vi.mocked(console.error).mock.calls.map((c) => c.join(" ")).filter((l) => l.startsWith("[alert]"));
    expect(alerts).toEqual([expect.stringContaining("zoom closure failed")]);
    expect(alerts[0]).toContain("The access change itself is saved, and no student saw an error.");
    expect(alerts[0]).not.toContain("A student's save");
    expect(alerts[0]).not.toContain(EMAIL);
  });

  it("a cancellation goes ahead when it can't be remembered; the host then decides", async () => {
    const z = zoomWith([reg("approved")], { cancelledAreDenied: true });
    state.metaWritesFail = true;
    await cancelZoomForRefund("acme", "course-a", offering, EMAIL);
    expect(z.regs[0]!.status).toBe("denied");
    state.metaWritesFail = false;
    expect((await open()).joinNote).toBe("denied");
  });
});

it("the card asks a denied student to write to the course team, with no link", () => {
  const { zoomRegistration: _r, ...rest } = live;
  const html = renderToStaticMarkup(<LiveSessionCard live={rest} state="upcoming" joinNote="denied" />);
  expect(html).toContain('data-zoom-note="denied"');
  expect(html).toContain("Ask the course team");
  expect(html).not.toContain("Join on Zoom");
  expect(html).not.toMatch(/denied by|refus|error/i);
});
