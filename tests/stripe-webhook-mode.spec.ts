/**
 * POST /api/stripe/webhook only acts on events of the Stripe mode its secret key is for: a test-mode
 * event is not recorded by a live-key deployment, and a live event is not recorded by a test-key one.
 */
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const handled = vi.hoisted(() => ({ events: [] as string[] }));
vi.mock("@/lib/checkout", () => ({
  handleStripeEvent: async (event: { id: string }) => {
    handled.events.push(event.id);
    return { result: "ignored", reason: "test" };
  },
}));
vi.mock("@/lib/alerts", async (orig) => ({ ...(await orig<typeof import("@/lib/alerts")>()), sendAlert: async () => undefined }));

const SECRET = "whsec_test_secret_for_mode_checks";

function signed(livemode: boolean, id: string) {
  const payload = JSON.stringify({ id, object: "event", type: "checkout.session.completed", livemode, data: { object: { id: "cs_x" } } });
  const header = new Stripe("sk_test_placeholder").webhooks.generateTestHeaderString({ payload, secret: SECRET });
  return new Request("https://example.test/api/stripe/webhook", { method: "POST", body: payload, headers: { "stripe-signature": header } });
}

async function post(key: string, livemode: boolean, id: string) {
  vi.stubEnv("STRIPE_SECRET_KEY", key);
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  vi.resetModules();
  const { POST } = await import("@/app/api/stripe/webhook/route");
  const res = await POST(signed(livemode, id));
  return { status: res.status, body: (await res.json()) as { result?: string } };
}

beforeEach(() => {
  handled.events.length = 0;
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Stripe webhook and the mode of the configured key", () => {
  it("a live key ignores test-mode events", async () => {
    const r = await post("rk_live_abc", false, "evt_test_mode");
    expect(r.status).toBe(200);
    expect(r.body.result).toBe("ignored");
    expect(handled.events).toEqual([]);
  });

  it("a test key ignores live events", async () => {
    const r = await post("sk_test_abc", true, "evt_live_mode");
    expect(r.status).toBe(200);
    expect(handled.events).toEqual([]);
  });

  it("events of the key's own mode are handled", async () => {
    expect((await post("rk_live_abc", true, "evt_live")).status).toBe(200);
    expect((await post("rk_test_abc", false, "evt_test")).status).toBe(200);
    expect(handled.events).toEqual(["evt_live", "evt_test"]);
  });

  it("a key with an unrecognised prefix lets events through, as before", async () => {
    await post("custom_key", false, "evt_unknown_a");
    await post("custom_key", true, "evt_unknown_b");
    expect(handled.events).toEqual(["evt_unknown_a", "evt_unknown_b"]);
  });
});
