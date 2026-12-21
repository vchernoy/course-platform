import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHECKOUTS_PER_WINDOW, CHECKOUT_WINDOW_SECONDS, checkoutThrottle, releaseCheckoutSlot, type CheckoutThrottleStore } from "../lib/checkout-throttle";

const WINDOW_MS = CHECKOUT_WINDOW_SECONDS * 1000;
const T0 = 1_800_000_000_000 - (1_800_000_000_000 % WINDOW_MS); // the start of a window

// Simulates the two Lua scripts (take: INCR + EXPIRE when no TTL; give back: DECR only if the key exists and is above 0).
function fakeStore(opts: { fail?: boolean } = {}) {
  const counts = new Map<string, number>();
  const ttl = new Map<string, number>();
  const store = {
    eval: async (script: string, keys: string[], args: string[]) => {
      if (opts.fail) throw new Error("redis down");
      const key = keys[0]!;
      if (script.includes("INCR")) {
        const n = (counts.get(key) ?? 0) + 1;
        counts.set(key, n);
        if (!ttl.has(key)) ttl.set(key, Number(args[0]));
        return n;
      }
      const n = counts.get(key);
      if (n !== undefined && n > 0) {
        counts.set(key, n - 1);
        return n - 1;
      }
      return 0;
    },
  } as unknown as CheckoutThrottleStore;
  const expire = (key: string) => {
    counts.delete(key);
    ttl.delete(key);
  };
  return { store, counts, ttl, expire };
}

describe("checkout sessions per user (lib/checkout-throttle.ts)", () => {
  it("allows the limit within the window, then refuses; each window's key expires", async () => {
    const { store, ttl } = fakeStore();
    for (let i = 0; i < CHECKOUTS_PER_WINDOW; i++) assert.equal((await checkoutThrottle("user_a", store, T0 + i)).result, "ok");
    assert.equal((await checkoutThrottle("user_a", store, T0 + 100)).result, "limit");
    assert.ok([...ttl.values()].every((t) => t >= CHECKOUT_WINDOW_SECONDS));
    // Another user has their own allowance; the next window starts afresh.
    assert.equal((await checkoutThrottle("user_b", store, T0)).result, "ok");
    assert.equal((await checkoutThrottle("user_a", store, T0 + WINDOW_MS)).result, "ok");
  });

  it("a few presses of Pay in a row all go through", async () => {
    const { store } = fakeStore();
    for (let i = 0; i < 4; i++) assert.equal((await checkoutThrottle("user_a", store, T0)).result, "ok");
  });

  it("refused tries don't use up more of the window", async () => {
    const { store, counts } = fakeStore();
    for (let i = 0; i < CHECKOUTS_PER_WINDOW + 5; i++) await checkoutThrottle("user_a", store, T0);
    assert.deepEqual([...counts.values()], [CHECKOUTS_PER_WINDOW]);
  });

  it("a slot given back (no session was created) can be used again", async () => {
    const { store, counts } = fakeStore();
    const taken = [];
    for (let i = 0; i < CHECKOUTS_PER_WINDOW; i++) taken.push(await checkoutThrottle("user_a", store, T0));
    await releaseCheckoutSlot(taken[0]!.slot, store);
    assert.deepEqual([...counts.values()], [CHECKOUTS_PER_WINDOW - 1]);
    assert.equal((await checkoutThrottle("user_a", store, T0)).result, "ok");
    assert.equal((await checkoutThrottle("user_a", store, T0)).result, "limit");
  });

  it("a late give-back from an expired window leaves the new window alone", async () => {
    const { store, counts, expire } = fakeStore();
    const inA = [];
    for (let i = 0; i < CHECKOUTS_PER_WINDOW; i++) inA.push(await checkoutThrottle("user_a", store, T0 + i));
    for (const key of counts.keys()) expire(key); // window A is over
    const inB = [];
    for (let i = 0; i < CHECKOUTS_PER_WINDOW; i++) inB.push(await checkoutThrottle("user_a", store, T0 + 2 * WINDOW_MS + i));
    assert.ok(inB.every((s) => s.result === "ok"));
    const before = [...counts.entries()];
    // A's try fails late: its give-back is for A's key, not B's.
    await releaseCheckoutSlot(inA[0]!.slot, store);
    assert.deepEqual([...counts.entries()], before);
    assert.equal((await checkoutThrottle("user_a", store, T0 + 2 * WINDOW_MS + 99)).result, "limit");
  });

  it("giving back never leaves a negative count", async () => {
    const { store, counts } = fakeStore();
    const s = await checkoutThrottle("user_a", store, T0);
    await releaseCheckoutSlot(s.slot, store);
    await releaseCheckoutSlot(s.slot, store);
    assert.equal(counts.get(s.slot!), 0);
  });

  it("no limit without Redis; refused (not let through) when Redis is configured but fails", async () => {
    assert.equal((await checkoutThrottle("user_a", null)).result, "ok");
    const { store } = fakeStore({ fail: true });
    const log = console.error;
    console.error = () => undefined;
    try {
      assert.equal((await checkoutThrottle("user_a", store)).result, "error");
    } finally {
      console.error = log;
    }
  });
});
