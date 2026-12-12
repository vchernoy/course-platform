import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { codeTriesBlocked, FAILED_CODES_PER_HOUR, noteFailedCodes, type CodeThrottleStore } from "../lib/code-throttle";

function fakeStore() {
  const values = new Map<string, number>();
  const ttl = new Map<string, number>();
  const store = {
    get: async (k: string) => values.get(k) ?? null,
    incrby: async (k: string, n: number) => {
      values.set(k, (values.get(k) ?? 0) + n);
      return values.get(k)!;
    },
    expire: async (k: string, seconds: number, option?: string) => {
      if (option === "NX" && ttl.has(k)) return 0;
      ttl.set(k, seconds);
      return 1;
    },
  } as unknown as CodeThrottleStore;
  return { store, values, ttl };
}

describe("failed discount codes per user (lib/code-throttle.ts)", () => {
  it("blocks after the hourly limit of codes that didn't work, per user", async () => {
    const { store, ttl } = fakeStore();
    assert.equal(await codeTriesBlocked("user_a", store), false);
    await noteFailedCodes("user_a", FAILED_CODES_PER_HOUR - 1, store);
    assert.equal(await codeTriesBlocked("user_a", store), false);
    await noteFailedCodes("user_a", 1, store);
    assert.equal(await codeTriesBlocked("user_a", store), true);
    assert.equal(await codeTriesBlocked("user_b", store), false);
    // The window starts with the first failure and isn't pushed back by later ones.
    assert.deepEqual([...ttl.values()], [3600]);
  });

  it("without Redis, or when it fails, codes are checked as before", async () => {
    assert.equal(await codeTriesBlocked("user_a", null), false);
    await noteFailedCodes("user_a", 5, null);
    const broken = { get: async () => { throw new Error("down"); }, incrby: async () => { throw new Error("down"); }, expire: async () => 1 } as unknown as CodeThrottleStore;
    assert.equal(await codeTriesBlocked("user_a", broken), false);
    await noteFailedCodes("user_a", 5, broken);
  });

  it("nothing is counted for zero failures", async () => {
    const { store, values } = fakeStore();
    await noteFailedCodes("user_a", 0, store);
    assert.equal(values.size, 0);
  });
});
