/**
 * POST /api/stripe/webhook, the steps after the record is written: a paid event of a course without
 * Zoom registration is done even when the account's paid mark can't be saved; with Zoom registration,
 * and for every refund, the failure asks Stripe to retry. The alert says what was already recorded.
 */
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SESSION = "cs_live_a1B2c3D4e5F6g7H8i9J0";
const METADATA = { source: "course-platform", offering: "course-a", customer: "acme", user_id: "user_123", email: "buyer@example.com", access_course: "unlimited" };

const state = vi.hoisted(() => ({
  zoomRegistration: false,
  accountDown: false,
  writeFails: false,
  written: [] as string[],
  marks: [] as string[],
  alerts: [] as { title: string; details?: Record<string, string | undefined> }[],
}));

vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({
    users: {
      getUser: async (id: string) => {
        if (state.accountDown) throw new Error("account service down");
        return { id, privateMetadata: state.marks.length ? { zoomPayments: { "course-a": { paid: [...state.marks], refunded: [] } } } : {} };
      },
      updateUserMetadata: async (_id: string, patch: { privateMetadata: { zoomPayments: Record<string, { paid: string[] }> } }) => {
        state.marks = patch.privateMetadata.zoomPayments["course-a"]!.paid;
      },
    },
  }),
  currentUser: async () => null,
}));
vi.mock("@/lib/redis-env", () => ({ redisFromEnv: () => null, redisCredentials: () => null }));
vi.mock("@/lib/content-roots", async (orig) => ({ ...(await orig<typeof import("@/lib/content-roots")>()), customerOfOffering: () => "acme" }));
vi.mock("@/lib/offerings", async (orig) => ({
  ...(await orig<typeof import("@/lib/offerings")>()),
  loadOffering: () => ({ title: "Course A", modules: [{ slug: "m", title: "M", lessons: [], live: state.zoomRegistration ? { zoomRegistration: { meetingId: "83212345678" } } : { zoom: { url: "https://zoom.us/j/1" } } }] }),
}));
vi.mock("@/lib/enrollment-writer", () => ({
  writeEnrollmentRecord: async () => {
    if (state.writeFails) throw new Error("GitHub refused the record (HTTP 500)");
    state.written.push("enrollment");
    return state.written.length > 1 ? "exists" : "created";
  },
  writeRefundRecord: async () => {
    state.written.push("refund");
    return "created";
  },
}));
vi.mock("@/lib/kit", () => ({ kitSubscribe: async () => "skipped", kitTags: { student: (s: string) => s } }));
vi.mock("@/lib/welcome-email", () => ({ loadWelcomeIntro: () => null, sendWelcomeEmail: async () => "sent" }));
vi.mock("@/lib/alerts", () => ({
  sendAlert: async (a: (typeof state.alerts)[number]) => {
    state.alerts.push(a);
    return [];
  },
}));
vi.mock("@/lib/stripe", async (orig) => ({
  ...(await orig<typeof import("@/lib/stripe")>()),
  stripeClient: () => ({
    webhooks: new Stripe("sk_test_placeholder").webhooks,
    checkout: { sessions: { list: async () => ({ data: [{ id: SESSION, metadata: METADATA }] }) } },
    refunds: { list: () => ({ autoPagingToArray: async () => [] }) },
  }),
}));

import { POST } from "@/app/api/stripe/webhook/route";

const SECRET = "whsec_test_secret_for_followups";
async function deliver(type: string, object: Record<string, unknown>): Promise<number> {
  const payload = JSON.stringify({ id: "evt_1", object: "event", type, created: 1_800_000_000, livemode: true, data: { object } });
  const signature = new Stripe("sk_test_placeholder").webhooks.generateTestHeaderString({ payload, secret: SECRET });
  return (await POST(new Request("https://example.test/api/stripe/webhook", { method: "POST", body: payload, headers: { "stripe-signature": signature } }))).status;
}
const paid = () => deliver("checkout.session.completed", { id: SESSION, payment_status: "paid", metadata: METADATA, amount_total: 30000, currency: "usd" });
const refunded = () => deliver("charge.refunded", { id: "ch_1", amount: 30000, amount_refunded: 30000, refunded: true, currency: "usd", payment_intent: "pi_1" });

beforeEach(() => {
  Object.assign(state, { zoomRegistration: false, accountDown: false, writeFails: false, written: [], marks: [], alerts: [] });
  vi.stubEnv("STRIPE_SECRET_KEY", "rk_live_x");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  for (const m of ["info", "error"] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("after a paid checkout is recorded", () => {
  it("the paid mark is saved for every course", async () => {
    expect(await paid()).toBe(200);
    expect(state.marks).toEqual([SESSION]);
    expect(state.alerts).toEqual([]);
  });

  it("without Zoom registration, a failure to save it is logged and the event is done", async () => {
    state.accountDown = true;
    expect(await paid()).toBe(200);
    expect(state.written).toEqual(["enrollment"]);
    expect(state.alerts).toEqual([]);
    expect(vi.mocked(console.error).mock.calls.join("\n")).toContain("account service down");
  });

  it("with Zoom registration, it fails and is retried, and the alert says the payment is recorded", async () => {
    Object.assign(state, { zoomRegistration: true, accountDown: true });
    expect(await paid()).toBe(500);
    expect(state.alerts.map((a) => a.title)).toEqual(["Payment recorded, follow-up step failed"]);
    state.accountDown = false;
    expect(await paid()).toBe(200);
    expect(state.marks).toEqual([SESSION]);
  });

  it("a record that can't be written still fails, for any course", async () => {
    state.writeFails = true;
    expect(await paid()).toBe(500);
    expect(state.alerts.map((a) => a.title)).toEqual(["Payment not recorded"]);
    expect(state.marks).toEqual([]);
  });
});

it("after a refund is recorded, a failure is retried for every course", async () => {
  state.accountDown = true;
  expect(await refunded()).toBe(500);
  expect(state.written).toEqual(["refund"]);
  expect(state.alerts.map((a) => a.title)).toEqual(["Refund recorded, follow-up step failed"]);
});
