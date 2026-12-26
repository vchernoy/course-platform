/**
 * A Redis that takes the request and never answers can't hold up the checkout (#408): the limit on
 * checkouts and the limit on wrong codes give up after QUICK_REDIS_MS and refuse (the
 * checkout limit then waits once more, to give back a try that may have been counted).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkoutThrottle } from "@/lib/checkout-throttle";
import { mayTryCodes } from "@/lib/code-throttle";

beforeEach(() => {
  vi.stubEnv("KV_REST_API_URL", "https://silent-redis.example");
  vi.stubEnv("KV_REST_API_TOKEN", "t");
  vi.stubGlobal("fetch", (_url: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a Redis that doesn't answer", () => {
  it.each([
    ["the checkout limit", async () => (await checkoutThrottle("user_a")).result, "error"],
    ["the wrong codes limit", () => mayTryCodes("user_a", ["SPRING"]), null],
  ] as const)("%s refuses in time", async (_what, call, refused) => {
    const start = Date.now();
    expect(await call()).toBe(refused);
    expect(Date.now() - start).toBeLessThan(4500);
  });
});
