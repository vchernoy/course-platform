import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHECKOUTS_PER_WINDOW, CHECKOUT_WINDOW_SECONDS, checkoutThrottle, releaseCheckoutSlot, type CheckoutThrottleStore } from "../lib/checkout-throttle";

const WINDOW_MS = CHECKOUT_WINDOW_SECONDS * 1000;
const T0 = 1_800_000_000_000 - (1_800_000_000_000 % WINDOW_MS); // the start of a window

// Simulates the two Lua scripts (take: SADD + EXPIRE when no TTL + SCARD; give back: SREM).
function fakeStore(opts: { fail?: boolean; lostAnswer?: boolean } = {}) {
  const sets = new Map<string, Set<string>>();
  const ttl = new Map<string, number>();
  const store = {
    eval: async (script: string, keys: string[], args: string[]) => {
      if (opts.fail) throw new Error("redis down");
      const key = keys[0]!;
      if (script.includes("SADD")) {
        const set = sets.get(key) ?? new Set<string>();
        sets.set(key, set.add(args[1]!));
        if (!ttl.has(key)) ttl.set(key, Number(args[0]));
        if (opts.lostAnswer) throw new Error("no answer in time");
        return set.size;
      }
      return Number(sets.get(key)?.delete(args[0]!) ?? false);
    },
  } as unknown as CheckoutThrottleStore;
  const expire = (key: string) => {
    sets.delete(key);
    ttl.delete(key);
  };
  const counts = () => [...sets].map(([k, s]) => [k, s.size] as const);
  return { store, sets, counts, ttl, expire };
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
    assert.deepEqual(counts().map(([, n]) => n), [CHECKOUTS_PER_WINDOW]);
  });

  it("a slot given back (no session was created) can be used again", async () => {
    const { store, counts } = fakeStore();
    const taken = [];
    for (let i = 0; i < CHECKOUTS_PER_WINDOW; i++) taken.push(await checkoutThrottle("user_a", store, T0));
    await releaseCheckoutSlot(taken[0]!.slot, store);
    assert.deepEqual(counts().map(([, n]) => n), [CHECKOUTS_PER_WINDOW - 1]);
    assert.equal((await checkoutThrottle("user_a", store, T0)).result, "ok");
    assert.equal((await checkoutThrottle("user_a", store, T0)).result, "limit");
  });

  it("a late give-back from an expired window leaves the new window alone", async () => {
    const { store, sets, counts, expire } = fakeStore();
    const inA = [];
    for (let i = 0; i < CHECKOUTS_PER_WINDOW; i++) inA.push(await checkoutThrottle("user_a", store, T0 + i));
    for (const key of sets.keys()) expire(key); // window A is over
    const inB = [];
    for (let i = 0; i < CHECKOUTS_PER_WINDOW; i++) inB.push(await checkoutThrottle("user_a", store, T0 + 2 * WINDOW_MS + i));
    assert.ok(inB.every((s) => s.result === "ok"));
    const before = counts();
    // A's try fails late: its give-back is for A's key, not B's.
    await releaseCheckoutSlot(inA[0]!.slot, store);
    assert.deepEqual(counts(), before);
    assert.equal((await checkoutThrottle("user_a", store, T0 + 2 * WINDOW_MS + 99)).result, "limit");
  });

  it("giving a slot back twice frees one slot only", async () => {
    const { store, counts } = fakeStore();
    const s = await checkoutThrottle("user_a", store, T0);
    await checkoutThrottle("user_a", store, T0);
    await releaseCheckoutSlot(s.slot, store);
    await releaseCheckoutSlot(s.slot, store);
    assert.deepEqual(counts().map(([, n]) => n), [1]);
  });

  it("a try that was counted but never answered doesn't keep its slot", async (t) => {
    t.mock.method(console, "error", () => {});
    const { store, counts } = fakeStore({ lostAnswer: true });
    assert.equal((await checkoutThrottle("user_a", store, T0)).result, "error");
    assert.deepEqual(counts().map(([, n]) => n), [0]);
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
