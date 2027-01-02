/**
 * POST /api/stripe/webhook, the steps after the record is written: a paid event of a course without
 * Zoom registration is done even when the account's paid mark can't be saved; with Zoom registration,
 * and for every refund, the failure asks Stripe to retry. The alert says what was already recorded.
 * A card dispute of one of our payments alerts the owner once its state is recorded (who loses and
 * regains access: zoom-dispute.spec.ts).
 */
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SESSION = "cs_live_a1B2c3D4e5F6g7H8i9J0";
const METADATA = { source: "course-platform", offering: "course-a", customer: "acme", user_id: "user_123", email: "buyer@example.com", access_course: "unlimited", title: "Course A as sold" };

const state = vi.hoisted(() => ({
  zoomRegistration: false,
  /** The course's file has a mistake. */
  courseBroken: false,
  /** The emails to buyers and the alerts, as they were sent. */
  order: [] as string[],
  welcomed: [] as { offeringTitle: string; modules: unknown[] }[],
  accountDown: false,
  accountError: null as Error | null,
  writeFails: false,
  written: [] as string[],
  marks: [] as string[],
  /** The alert channels set up, and whether they accept an alert. */
  channels: ["slack"],
  delivered: true,
  sessions: [] as { id: string; metadata: Record<string, string> }[],
  priorities: [] as (string | undefined)[],
  alerts: [] as { title: string; details?: Record<string, string | undefined> }[],
}));

vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({
    users: {
      getUser: async (id: string) => {
        if (state.accountError) throw state.accountError;
        if (state.accountDown) throw new Error("account service down");
        return { id, privateMetadata: state.marks.length ? { zoomPayments: { "course-a": { paid: [...state.marks], refunded: [] } } } : {} };
      },
      updateUserMetadata: async (_id: string, patch: { privateMetadata: { zoomPayments: Record<string, { paid: string[] }> } }) => {
        state.marks = patch.privateMetadata.zoomPayments["course-a"]!.paid ?? state.marks;
      },
    },
  }),
  currentUser: async () => null,
}));
vi.mock("@/lib/redis-env", () => ({ redisFromEnv: () => null, redisCredentials: () => null }));
vi.mock("@/lib/content-roots", async (orig) => ({ ...(await orig<typeof import("@/lib/content-roots")>()), customerOfOffering: () => "acme" }));
vi.mock("@/lib/offerings", async (orig) => ({
  ...(await orig<typeof import("@/lib/offerings")>()),
  loadOffering: () => {
    if (state.courseBroken) throw new Error('offering.yaml: unknown key "acess" (owner@example.com)');
    return { title: "Course A", modules: [{ slug: "m", title: "M", lessons: [], live: state.zoomRegistration ? { zoomRegistration: { meetingId: "83212345678" } } : { zoom: { url: "https://zoom.us/j/1" } } }] };
  },
}));
vi.mock("@/lib/enrollment-writer", () => ({
  writeEnrollmentRecord: async () => {
    if (state.writeFails) throw new Error("GitHub refused the record (HTTP 500)");
    state.written.push("enrollment");
    return state.written.length > 1 ? "exists" : "created";
  },
  recordDispute: async (_customer: string, d: { state: string; event: string }, opts: { lift: boolean }) => {
    if (opts.lift) return { nothingToLift: true };
    state.written.push(`dispute ${d.state}`);
    return { standing: d, writtenBy: d.event };
  },
  disputeInSource: async () => undefined,
  writeRefundRecord: async () => {
    state.written.push("refund");
    return "created";
  },
}));
vi.mock("@/lib/kit", () => ({ kitSubscribe: async () => "skipped", kitTags: { student: (s: string) => s } }));
vi.mock("@/lib/welcome-email", () => ({ loadWelcomeIntro: () => null, sendWelcomeEmail: async (_customer: string, mail: (typeof state.welcomed)[number]) => { state.welcomed.push(mail); state.order.push("email"); return "sent"; } }));
vi.mock("@/lib/alerts", () => ({
  alertChannels: () => state.channels,
  sendAlert: async (a: (typeof state.alerts)[number], opts?: { priority?: string }) => {
    state.alerts.push(a);
    state.order.push("alert");
    state.priorities.push(opts?.priority);
    return state.delivered ? state.channels : [];
  },
}));
vi.mock("@/lib/stripe", async (orig) => ({
  ...(await orig<typeof import("@/lib/stripe")>()),
  stripeClient: () => ({
    webhooks: new Stripe("sk_test_placeholder").webhooks,
    checkout: { sessions: { list: async () => ({ data: state.sessions }) } },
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
  Object.assign(state, { zoomRegistration: false, courseBroken: false, order: [], welcomed: [], accountDown: false, accountError: null, writeFails: false, written: [], marks: [], alerts: [], priorities: [], channels: ["slack"], delivered: true, sessions: [{ id: SESSION, metadata: METADATA }] });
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

  it("a mistake in the course's file doesn't stop it: recorded, marked and welcomed at once, and the owner is told (#493)", async () => {
    state.courseBroken = true;
    expect(await paid()).toBe(200);
    expect(state.written).toEqual(["enrollment"]);
    expect(state.marks).toEqual([SESSION]);
    expect(state.welcomed).toMatchObject([{ offeringTitle: "Course A as sold", modules: [] }]);
    expect(state.alerts.map((a) => a.title)).toEqual(["Payment recorded, but its course can't be opened"]);
    expect(state.alerts[0]!.details).toMatchObject({ Offering: "course-a", Object: SESSION, Error: expect.stringContaining("unknown key") });
    // The email doesn't wait for the alert.
    expect(state.order).toEqual(["email", "alert"]);
    // A later delivery repeats neither the email nor the message.
    expect(await paid()).toBe(200);
    expect([state.welcomed.length, state.alerts.length]).toEqual([1, 1]);
  });

  it("the alert has no email addresses, and a checkout from before the title was kept is welcomed by the course's address", async () => {
    state.courseBroken = true;
    const { title: _title, ...old } = METADATA;
    expect(await deliver("checkout.session.completed", { id: SESSION, payment_status: "paid", metadata: old })).toBe(200);
    expect(state.welcomed).toMatchObject([{ offeringTitle: "course-a" }]);
    expect(state.alerts[0]!.details!.Error).toBe('offering.yaml: unknown key "acess" ([email])');
  });

  it("a readable course is welcomed with its title and sessions of now", async () => {
    expect(await paid()).toBe(200);
    expect(state.welcomed).toMatchObject([{ offeringTitle: "Course A", modules: [{ slug: "m" }] }]);
  });

  it("when the course can't be read and the mark can't be saved, Stripe retries: the course may have Zoom registration", async () => {
    Object.assign(state, { courseBroken: true, accountDown: true });
    expect(await paid()).toBe(500);
    expect(state.alerts.at(-1)).toMatchObject({ title: "Payment recorded, follow-up step failed", details: { Error: expect.stringContaining("account service down") } });
  });

  it("with Zoom registration, it fails and is retried, and the alert says the payment is recorded", async () => {
    Object.assign(state, { zoomRegistration: true, accountDown: true });
    expect(await paid()).toBe(500);
    expect(state.alerts.map((a) => a.title)).toEqual(["Payment recorded, follow-up step failed"]);
    state.accountDown = false;
    expect(await paid()).toBe(200);
    expect(state.marks).toEqual([SESSION]);
  });

  it("keeps the retry and follow-up alert, but redacts the failed Redis command", async () => {
    state.zoomRegistration = true;
    state.accountError = Object.assign(new Error('ERR max requests limit exceeded, command was: ["set","student@example.com","private-state"]'), { name: "UpstashError" });
    expect(await paid()).toBe(500);
    expect(state.alerts.map((a) => a.title)).toEqual(["Payment recorded, follow-up step failed"]);
    expect(state.alerts[0]?.details?.Error).toBe("UpstashError: ERR max requests limit exceeded");
    expect(vi.mocked(console.error).mock.calls.join("\n")).not.toMatch(/student@example\.com|private-state|command was/);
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

describe("a card dispute", () => {
  const dispute = (type: "created" | "closed", over: Record<string, unknown> = {}) =>
    deliver(`charge.dispute.${type}`, {
      id: "dp_1",
      amount: 30000,
      currency: "usd",
      reason: "product_not_received",
      status: "needs_response",
      payment_intent: "pi_1",
      evidence_details: { due_by: Date.parse("2027-03-20T23:59:00Z") / 1000 },
      evidence: { customer_email_address: "buyer@example.com" },
      ...over,
    });

  it("opened: the owner hears what, how much and by when, without the buyer's email, and that access is paused", async () => {
    expect(await dispute("created")).toBe(200);
    expect(state.alerts).toHaveLength(1);
    expect(state.alerts[0]).toMatchObject({
      title: "Payment dispute opened",
      details: { Offering: "course-a", Amount: "$300", Reason: "product not received", Status: "needs response", "Answer by": "2027-03-20 23:59 UTC", Dispute: "dp_1", Checkout: SESSION },
    });
    expect(state.priorities).toEqual(["essential"]);
    expect(JSON.stringify(state.alerts)).not.toContain("@");
    expect(state.alerts[0]!.details!["What happens"]).toContain("Access to the course is paused");
    expect(state.written).toEqual(["dispute open"]);
  });

  it("each kind has its own title; a decided one has no deadline", async () => {
    for (const [type, status, title] of [
      ["created", "warning_needs_response", "Payment inquiry opened"],
      ["created", "lost", "Payment dispute lost"],
      ["closed", "won", "Payment dispute won"],
      ["closed", "lost", "Payment dispute lost"],
      ["closed", "warning_closed", "Payment inquiry closed"],
      ["closed", "prevented", "Payment dispute prevented"],
    ] as const) {
      state.alerts = [];
      expect(await dispute(type, { status })).toBe(200);
      expect(state.alerts.map((a) => a.title)).toEqual([title]);
      expect(Boolean(state.alerts[0]!.details?.["Answer by"])).toBe(title === "Payment inquiry opened");
    }
    // Inquiries and prevented disputes record nothing.
    expect(state.written).toEqual(["dispute lost", "dispute won", "dispute lost"]);
  });

  it("of a payment that isn't ours: ignored", async () => {
    state.sessions = [];
    expect(await dispute("created")).toBe(200);
    state.sessions = [{ id: SESSION, metadata: { source: "other-app" } }];
    expect(await dispute("created")).toBe(200);
    expect(await dispute("created", { payment_intent: null })).toBe(200);
    expect(state.alerts).toEqual([]);
  });

  it("an alert no channel accepted is retried; with no channel set up there is nothing to retry", async () => {
    state.delivered = false;
    expect(await dispute("created")).toBe(500);
    expect(state.alerts.map((a) => a.title)).toEqual(["Payment dispute opened", "Payment dispute: details not sent"]);
    state.channels = [];
    expect(await dispute("created")).toBe(200);
  });
});
