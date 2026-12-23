import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** saveSelfTestResult (lib/self-test-store.ts): how many scores each store keeps (#331). */
const clerk = vi.hoisted(() => ({ user: {} as Record<string, unknown> & { privateMetadata: Record<string, unknown> }, merge: (() => {}) as (patch: unknown) => void }));
vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({
    users: {
      getUser: async () => clerk.user,
      updateUserMetadata: async (_id: string, { privateMetadata }: { privateMetadata: unknown }) => clerk.merge(privateMetadata),
    },
  }),
  currentUser: async () => clerk.user,
}));

import { parseSelfTestResults, SELFTEST_BUDGET_BYTES, SELFTEST_REDIS_BUDGET_BYTES } from "@/lib/self-test-results";
import { saveSelfTestResult } from "@/lib/self-test-store";
import { mergePatch, setUserStateStoreForTests, type CasChange, type UserStateRedis } from "@/lib/user-state";

const EMAIL = "student@example.com";
const id = (n: number) => n.toString(16).padStart(10, "0");

function clerkUser(email: string | null, privateMetadata: Record<string, unknown> = {}) {
  const addr = email ? { emailAddress: email, verification: { status: "verified" } } : null;
  return { id: "user_a", privateMetadata, primaryEmailAddress: addr, emailAddresses: addr ? [addr] : [] };
}

/** Redis with one person's hash. */
const hash = new Map<string, string>();
const redis: UserStateRedis = {
  hmget: async (_key, fields) => fields.map((f) => hash.get(f) ?? null),
  hmgetMany: async () => [],
  cas: async (_key, changes: readonly CasChange[]) => {
    for (const c of changes) if (c.next !== null) hash.set(c.field, c.next);
    return true;
  },
  smembers: async () => [],
};
const kept = (raw: unknown, offering = "course") => Object.keys(parseSelfTestResults(raw)[offering] ?? {}).length;

async function take(from: number, to: number, offering = "course") {
  for (let n = from; n < to; n++) await saveSelfTestResult("user_a", offering, id(n), { score: 1, total: 5, day: 20_000 + n });
}

beforeEach(() => {
  hash.clear();
  clerk.merge = (patch) => {
    clerk.user.privateMetadata = mergePatch(clerk.user.privateMetadata, patch) as Record<string, unknown>;
  };
});
afterEach(() => setUserStateStoreForTests(undefined));

describe("how many self-test scores are kept (#331)", () => {
  it("in Redis: every test of a long course and more, with what was saved under the old limit", async () => {
    setUserStateStoreForTests(redis);
    // Scores saved in Clerk before: copied on the first save, and none is dropped.
    const old = Object.fromEntries(Array.from({ length: 40 }, (_, n) => [id(n), [1, 5, 20_000 + n]]));
    clerk.user = clerkUser(EMAIL, { selftests: { course: old } });
    await take(40, 200);
    await take(200, 260, "second-course");
    const stored = JSON.parse(hash.get("selftests")!) as unknown;
    expect(kept(stored)).toBe(200);
    expect(kept(stored, "second-course")).toBe(60);
  });

  it("in Redis there is still a limit: the oldest go first", async () => {
    setUserStateStoreForTests(redis);
    clerk.user = clerkUser(EMAIL);
    await take(0, 600);
    const raw = hash.get("selftests")!;
    expect(raw.length).toBeLessThanOrEqual(SELFTEST_REDIS_BUDGET_BYTES);
    const ids = Object.keys((JSON.parse(raw) as { course: object }).course);
    expect(ids.length).toBeGreaterThan(400);
    expect(ids).toContain(id(599));
    expect(ids).not.toContain(id(0));
  });

  it("in Clerk metadata the small limit stays: without Redis, and for an account without a verified email", async () => {
    for (const [store, email] of [[null, EMAIL], [redis, null]] as const) {
      setUserStateStoreForTests(store);
      clerk.user = clerkUser(email);
      await take(0, 80);
      const raw = clerk.user.privateMetadata.selftests;
      expect(JSON.stringify(raw).length).toBeLessThanOrEqual(SELFTEST_BUDGET_BYTES);
      expect(kept(raw)).toBeGreaterThan(40);
      expect(hash.has("selftests")).toBe(false);
    }
  });
});
