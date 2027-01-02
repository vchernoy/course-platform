/**
 * Everywhere else a Redis command may fail (lib/log-error.ts, #406): the server log says what failed,
 * and never the command, which holds an email and the saved state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const EMAIL = "student@example.com";
const TEXT = "UpstashError: ERR max requests limit exceeded";

const state = vi.hoisted(() => ({ after: [] as (() => Promise<void>)[], readFails: false }));
/** As the Upstash client words it. */
const failure = vi.hoisted(() => () => {
  const e = new Error('ERR max requests limit exceeded, command was: ["evalsha","…","1","ap:user:x","student@example.com","{\\"progress\\":{\\"secret-page\\":1}}"]');
  e.name = "UpstashError";
  return e;
});
const user = vi.hoisted(() => ({
  id: "user_1",
  firstName: "Pat",
  createdAt: 0,
  privateMetadata: {},
  primaryEmailAddress: { emailAddress: "student@example.com", verification: { status: "verified" } },
  emailAddresses: [{ emailAddress: "student@example.com", verification: { status: "verified" } }],
}));

vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => Promise<void>) => void state.after.push(fn) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "Mozilla/5.0" }), cookies: async () => ({ get: () => ({ value: "clicks" }) }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: "user_1" }),
  currentUser: async () => user,
  clerkClient: async () => ({ users: { getUser: async () => user, getUserList: async () => ({ data: [user] }) } }),
}));
vi.mock("@/lib/user-state", async (orig) => ({
  ...(await orig<typeof import("@/lib/user-state")>()),
  stateBackend: () => "redis",
  userStateStore: () => ({ hmget: () => Promise.reject(failure()) }),
  readState: async () => {
    if (state.readFails) throw failure();
    return {};
  },
  patchState: () => Promise.reject(failure()),
}));
// Owners' actions, up to the step under test.
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => "owner@example.com", canViewOffering: async () => true }));
vi.mock("@/lib/admin-auth", () => ({ canAdminSeeEnrollments: () => true }));
vi.mock("@/lib/content-roots", async (orig) => ({ ...(await orig<typeof import("@/lib/content-roots")>()), customerOfOffering: () => "acme" }));
vi.mock("@/lib/offerings", () => ({ loadOffering: () => ({ title: "Course", modules: [] }) }));
vi.mock("@/lib/enrollment-writer", () => ({
  enrollmentsWritable: () => true,
  writeAccessChange: async () => "created",
  readHouseholdEvents: async () => ({ events: [], nextSeq: 1 }),
  writeHouseholdEvent: async () => "created",
}));
vi.mock("@/lib/enrollment-records", async (orig) => ({
  ...(await orig<typeof import("@/lib/enrollment-records")>()),
  loadHouseholds: () => new Map(),
  loadEnrollmentRecords: () => [{ stripeSession: "cs_test_aaaaaaaaaaaa", offering: "course-a", email: "payer@example.com", paidAt: "2027-01-01T00:00:00Z" }],
}));
vi.mock("@/lib/students", async (orig) => ({
  ...(await orig<typeof import("@/lib/students")>()),
  loadStudentsForCustomer: () => ({ students: [] }),
  studentsAfterAccessChanges: () => ({ students: [] }),
  emailHasOfferingAccess: () => false,
  householdAccessFlips: () => ({ ended: ["one@example.com"], reopened: ["two@example.com"] }),
}));
vi.mock("@/lib/household", async (orig) => ({ ...(await orig<typeof import("@/lib/household")>()), householdProblemCode: () => null }));
vi.mock("@/lib/welcome-email", () => ({ loadWelcomeIntro: () => null, sendWelcomeEmail: async () => undefined }));
vi.mock("@/lib/request-origin", () => ({ requestOrigin: async () => "https://example.com" }));
vi.mock("@/lib/referral-attribution", async (orig) => ({ ...(await orig<typeof import("@/lib/referral-attribution")>()), profilePatch: () => ({ "course-a": {} }) }));

import { changeAccessAction } from "@/lib/access-actions";
import { checkoutThrottle } from "@/lib/checkout-throttle";
import { resetEmailBudgetMemory, sendViaResend } from "@/lib/email-budget";
import { noteWrongCodes } from "@/lib/code-throttle";
import { takeThrottleSlots } from "@/lib/contact-throttle";
import { decideHouseholdAction } from "@/lib/household-actions";
import { handleInboundEvent, type HandleDeps } from "@/lib/inbound-handle";
import { pushLive, readLive } from "@/lib/live-store";
import { questionThrottleState, releaseQuestionThrottle } from "@/lib/question-throttle";
import { syncReferralProfile } from "@/lib/referral-profile";
import { trackReferralVisit } from "@/lib/referral-visit";
import { zoomAfterPaid } from "@/lib/zoom-join";

/** A Redis client whose every command fails. */
const broken = new Proxy({}, { get: () => () => Promise.reject(failure()) }) as never;
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

let lines: string[];
beforeEach(() => {
  lines = [];
  state.after = [];
  state.readFails = false;
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void lines.push(args.join(" ")));
});
afterEach(() => {
  expect(lines.join("\n")).not.toMatch(/command was|secret-page|@example\.com/);
  vi.restoreAllMocks();
});

describe("the log lines of a failed Redis command", () => {
  it("throttles", async () => {
    await questionThrottleState("course-a", EMAIL, "2027-01-01T00:00:00Z", broken);
    await releaseQuestionThrottle("course-a", EMAIL, "2027-01-01T00:00:00Z", broken);
    await checkoutThrottle("user_1", broken);
    await takeThrottleSlots([{ key: "k", limit: 1 }], broken, "contact");
    await noteWrongCodes("user_1", "course-a", ["SPRING"], { store: broken });
    expect(lines).toEqual([
      `[help] question throttle unavailable: ${TEXT}`,
      `[help] question throttle not released: ${TEXT}`,
      `[checkout] throttle unavailable: ${TEXT}`,
      `[contact] throttle unavailable: ${TEXT}`,
      expect.stringMatching(/codes that didn't work not counted: UpstashError: ERR max requests limit exceeded$/),
    ]);
  });

  it("email budget fallback sends without exposing failed Redis commands", async () => {
    resetEmailBudgetMemory();
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    const result = await sendViaResend(
      { from: "sender@example.com", to: ["student@example.com"], subject: "Test", text: "Test" },
      { apiKey: "test", priority: "low", env: {}, fetch: fetch as unknown as typeof globalThis.fetch, store: broken },
    );
    expect(result).not.toBe("skipped-budget");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(lines).toContain(`[email-budget] Redis unavailable, counting on this instance only: ${TEXT}`);
  });

  it("messages kept until the next deploy", async () => {
    await pushLive("help:q", "course-a", { email: EMAIL }, broken);
    await readLive("help:q", "course-a", (x) => x as { at: string }, broken);
    expect(lines).toEqual([`[live] help:q course-a: not stored: ${TEXT}`, `[live] help:q course-a: not read: ${TEXT}`]);
  });

  it("a reply by email", async () => {
    const deps = { config: { domain: "in.example.org", webhookSecret: "w", tokenSecret: "t", apiKey: "k" }, store: broken, siteOrigin: "https://example.org", env: {}, fetch: async () => new Response(null, { status: 404 }) } as unknown as HandleDeps;
    await handleInboundEvent({ type: "email.received", data: { email_id: "0b8a2f0e-1111-4222-8333-444455556666" } }, deps);
    expect(lines.filter((l) => l === `[inbound] idempotency store unavailable: ${TEXT}`).length).toBeGreaterThanOrEqual(2);
  });

  it("the live payment state after a paid checkout", async () => {
    await zoomAfterPaid("user_1", "course-a", () => ({ modules: [] }), "cs_test_aaaaaaaaaaaa");
    expect(lines).toEqual([`[stripe] course-a cs_test_aaaaaaaaaaaa: paid mark not saved (no Zoom registration, not retried): ${TEXT}`]);
  });

  it("an owner's access change, for the student and their household", async () => {
    await expect(changeAccessAction(form({ offering: "course-a", email: EMAIL, change: "grant" }))).rejects.toThrow(/redirect .*done-grant/);
    expect(lines).toEqual([`[access] course-a: zoom state: ${TEXT}`, `[access] course-a: household zoom state: ${TEXT}`, `[access] course-a: household zoom state: ${TEXT}`]);
  });

  it("a household member added", async () => {
    const fields = { offering: "course-a", kind: "add", session: "cs_test_aaaaaaaaaaaa", email: "kid@example.com", relation: "child" };
    await expect(decideHouseholdAction(form(fields))).rejects.toThrow(/redirect/);
    expect(lines).toEqual([`[household] course-a: zoom state: ${TEXT}`]);
  });

  it("referral clicks", async () => {
    await syncReferralProfile(user as unknown as Parameters<typeof syncReferralProfile>[0], undefined);
    expect(lines).toEqual([`[referrals] profile update failed: ${TEXT}`]);
    lines = [];
    state.readFails = true;
    await trackReferralVisit("course-a", undefined);
    for (const fn of state.after) await fn();
    expect(lines).toEqual([`[referrals] visit: ${TEXT}`]);
  });
});
