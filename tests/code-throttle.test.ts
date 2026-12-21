import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { codesWorked, DISTINCT_CODES_PER_HOUR, mayTryCodes, type CodeThrottleStore } from "../lib/code-throttle";

// Simulates the Lua script (SADD, EXPIRE when there is no TTL, SCARD) and SREM.
function fakeStore() {
  const sets = new Map<string, Set<string>>();
  const ttl = new Map<string, number>();
  const store = {
    eval: async (_script: string, keys: string[], args: string[]) => {
      const [key] = keys;
      const set = sets.get(key) ?? new Set<string>();
      for (const c of args.slice(1)) set.add(c);
      sets.set(key, set);
      if (!ttl.has(key)) ttl.set(key, Number(args[0]));
      return set.size;
    },
    srem: async (key: string, ...members: string[]) => {
      const set = sets.get(key);
      let n = 0;
      for (const m of members) if (set?.delete(m)) n++;
      return n;
    },
  } as unknown as CodeThrottleStore;
  return { store, sets, ttl };
}

const codes = (n: number, prefix = "C") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

describe("discount code tries per user (lib/code-throttle.ts)", () => {
  it("allows up to the hourly number of distinct codes, then refuses", async () => {
    const { store, ttl } = fakeStore();
    for (const c of codes(DISTINCT_CODES_PER_HOUR)) assert.equal(await mayTryCodes("user_a", [c], store), true);
    assert.equal(await mayTryCodes("user_a", ["ONE-MORE"], store), false);
    assert.equal(ttl.get("ap:codetries:user_a"), 3600);
    // Another user has their own allowance.
    assert.equal(await mayTryCodes("user_b", ["X"], store), true);
  });

  it("doesn't count the same code again (case-insensitive)", async () => {
    const { store } = fakeStore();
    for (let i = 0; i < DISTINCT_CODES_PER_HOUR * 3; i++) assert.equal(await mayTryCodes("user_a", [i % 2 ? "save10" : "SAVE10"], store), true);
  });

  it("codes that worked don't use the allowance", async () => {
    const { store } = fakeStore();
    for (const c of codes(DISTINCT_CODES_PER_HOUR)) {
      assert.equal(await mayTryCodes("user_a", [c], store), true);
      await codesWorked("user_a", [c.toLowerCase()], store);
    }
    assert.equal(await mayTryCodes("user_a", codes(DISTINCT_CODES_PER_HOUR, "D"), store), true);
    assert.equal(await mayTryCodes("user_a", ["E"], store), false);
  });

  it("one request with too many codes is refused", async () => {
    const { store } = fakeStore();
    assert.equal(await mayTryCodes("user_a", codes(DISTINCT_CODES_PER_HOUR + 1), store), false);
  });

  it("allows codes without Redis or without codes; refuses them when Redis is configured but fails", async () => {
    assert.equal(await mayTryCodes("user_a", ["X"], null), true);
    const { store, sets } = fakeStore();
    assert.equal(await mayTryCodes("user_a", [], store), true);
    assert.equal(sets.size, 0);
    const failing = {
      eval: async () => {
        throw new Error("down");
      },
      srem: async () => {
        throw new Error("down");
      },
    } as unknown as CodeThrottleStore;
    assert.equal(await mayTryCodes("user_a", ["X"], failing), false);
    assert.equal(await mayTryCodes("user_a", [], failing), true);
    await codesWorked("user_a", ["X"], failing);
    await codesWorked("user_a", ["X"], null);
  });
});
