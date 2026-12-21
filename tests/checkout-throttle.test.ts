import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHECKOUTS_PER_WINDOW, CHECKOUT_WINDOW_SECONDS, checkoutThrottle, releaseCheckoutSlot, type CheckoutThrottleStore } from "../lib/checkout-throttle";

// Simulates the Lua script (INCR, EXPIRE when there is no TTL), DECR and INCR.
function fakeStore(opts: { fail?: boolean } = {}) {
  const counts = new Map<string, number>();
  const ttl = new Map<string, number>();
  const bump = (key: string, by: number) => counts.set(key, (counts.get(key) ?? 0) + by).get(key)!;
  const store = {
    eval: async (_script: string, keys: string[], args: string[]) => {
      if (opts.fail) throw new Error("redis down");
      const n = bump(keys[0]!, 1);
      if (!ttl.has(keys[0]!)) ttl.set(keys[0]!, Number(args[0]));
      return n;
    },
    decr: async (key: string) => bump(key, -1),
    incr: async (key: string) => bump(key, 1),
  } as unknown as CheckoutThrottleStore;
  return { store, counts, ttl };
}

describe("checkout sessions per user (lib/checkout-throttle.ts)", () => {
  it("allows the limit within the window, then refuses; the window is set once", async () => {
    const { store, ttl } = fakeStore();
    for (let i = 0; i < CHECKOUTS_PER_WINDOW; i++) assert.equal(await checkoutThrottle("user_a", store), "ok");
    assert.equal(await checkoutThrottle("user_a", store), "limit");
    assert.equal(ttl.get("ap:checkouts:user_a"), CHECKOUT_WINDOW_SECONDS);
    // Another user has their own allowance.
    assert.equal(await checkoutThrottle("user_b", store), "ok");
  });

  it("a few presses of Pay in a row all go through", async () => {
    const { store } = fakeStore();
    for (let i = 0; i < 4; i++) assert.equal(await checkoutThrottle("user_a", store), "ok");
  });

  it("refused tries don't use up more of the window", async () => {
    const { store, counts } = fakeStore();
    for (let i = 0; i < CHECKOUTS_PER_WINDOW + 5; i++) await checkoutThrottle("user_a", store);
    assert.equal(counts.get("ap:checkouts:user_a"), CHECKOUTS_PER_WINDOW);
  });

  it("a slot given back (no session was created) can be used again", async () => {
    const { store, counts } = fakeStore();
    for (let i = 0; i < CHECKOUTS_PER_WINDOW; i++) assert.equal(await checkoutThrottle("user_a", store), "ok");
    await releaseCheckoutSlot("user_a", store);
    assert.equal(counts.get("ap:checkouts:user_a"), CHECKOUTS_PER_WINDOW - 1);
    assert.equal(await checkoutThrottle("user_a", store), "ok");
    assert.equal(await checkoutThrottle("user_a", store), "limit");
  });

  it("giving back never leaves a negative count", async () => {
    const { store, counts } = fakeStore();
    await releaseCheckoutSlot("user_a", store);
    assert.equal(counts.get("ap:checkouts:user_a"), 0);
  });

  it("no limit without Redis; refused (not let through) when Redis is configured but fails", async () => {
    assert.equal(await checkoutThrottle("user_a", null), "ok");
    const { store } = fakeStore({ fail: true });
    const log = console.error;
    console.error = () => undefined;
    try {
      assert.equal(await checkoutThrottle("user_a", store), "error");
    } finally {
      console.error = log;
    }
  });
});
