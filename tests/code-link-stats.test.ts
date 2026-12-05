import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { codeLinkRows, configuredCodes, countableCodes, readCodeStats, recordCodeVisit } from "../lib/code-link-stats";
import type { DiscountRule } from "../lib/discounts";
import type { StatsStore } from "../lib/referral-stats";

function fakeStore(): StatsStore {
  const data = new Map<string, unknown>();
  const hash = (k: string) => (data.get(k) as Record<string, number>) ?? (data.set(k, {}), data.get(k) as Record<string, number>);
  const set = (k: string) => (data.get(k) as Set<string>) ?? (data.set(k, new Set()), data.get(k) as Set<string>);
  return {
    sadd: (async (k: string, ...m: string[]) => m.reduce((n, x) => (set(k).has(x) ? n : (set(k).add(x), n + 1)), 0)) as never,
    smembers: (async (k: string) => [...set(k)]) as never,
    hincrby: (async (k: string, f: string, by: number) => (hash(k)[f] = (hash(k)[f] ?? 0) + by)) as never,
    hgetall: (async (k: string) => (data.has(k) ? { ...hash(k) } : null)) as never,
    pfadd: (async (k: string, ...m: string[]) => m.reduce((n, x) => (set(k).has(x) ? n : (set(k).add(x), 1)), 0)) as never,
    pfcount: (async (k: string) => set(k).size) as never,
  };
}

const rule = (over: Partial<DiscountRule>): DiscountRule => ({ id: "d", label: "D", who: { everyone: true } as never, offerings: "all", exclusive: false, ...over });

describe("discount-code link counters (lib/code-link-stats.ts)", () => {
  it("counts only codes configured for the course, whatever the case", () => {
    const configured = configuredCodes(
      [rule({ id: "a", code: "winter10" }), rule({ id: "b", code: "OTHER-COURSE", offerings: ["other"] }), rule({ id: "c" })],
      "spring"
    );
    assert.deepEqual([...configured], ["WINTER10"]);
    assert.deepEqual(countableCodes(["winter10", "WINTER10", "MADEUP", "OTHER-COURSE", "<x>"], configured), ["WINTER10"]);
  });

  it("opens, people, sources, and each signed-in account once; a return from sign-in isn't another open", async () => {
    const s = fakeStore();
    await recordCodeVisit(s, "spring", "WINTER10", { open: true, visitorId: "v1", source: "facebook.com", userId: null });
    await recordCodeVisit(s, "spring", "WINTER10", { open: true, visitorId: "v1", source: "facebook.com", userId: null });
    await recordCodeVisit(s, "spring", "WINTER10", { open: true, visitorId: "v2", source: "t.me", userId: null });
    await recordCodeVisit(s, "spring", "WINTER10", { open: false, visitorId: "v2", source: "direct", userId: "user_abc" });
    await recordCodeVisit(s, "spring", "WINTER10", { open: true, visitorId: "v2", source: "t.me", userId: "user_abc" });
    await recordCodeVisit(s, "spring", "VIP2027", { open: true, visitorId: "v3", source: "direct", userId: null });
    const rows = await readCodeStats(s, "spring");
    assert.deepEqual(rows[0], { code: "WINTER10", opens: 4, people: 2, signedIn: 1, sources: { "facebook.com": 2, "t.me": 2 } });
    assert.deepEqual(rows.map((r) => r.code), ["WINTER10", "VIP2027"]);
    assert.deepEqual(await readCodeStats(s, "other"), []);
  });

  it("a Redis outage rejects the call and leaves no unhandled rejection", async () => {
    const down = (async () => {
      throw new Error("redis down");
    }) as never;
    const store = { sadd: down, smembers: down, hincrby: down, hgetall: down, pfadd: down, pfcount: down } as StatsStore;
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);
    try {
      for (const visit of [
        { open: true, visitorId: "v1", source: "direct", userId: "user_abc" },
        { open: false, visitorId: null, source: "direct", userId: "user_abc" },
        { open: true, visitorId: null, source: "direct", userId: null },
      ]) {
        await assert.rejects(recordCodeVisit(store, "spring", "WINTER10", visit), /redis down/);
      }
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("joins paid uses on this course, not refunded; codes paid but never opened from a link show too", () => {
    const stats = [{ code: "WINTER10", opens: 5, people: 4, signedIn: 2, sources: {} }];
    const records = [
      { offering: "spring", codes: ["winter10"] },
      { offering: "spring", codes: ["WINTER10", "VIP2027"] },
      { offering: "spring", codes: ["WINTER10"], refund: { refundedAt: "2027-01-01" } },
      { offering: "other", codes: ["WINTER10"] },
      { offering: "spring" },
    ];
    assert.deepEqual(
      codeLinkRows(stats, records, "spring").map((r) => [r.code, r.opens, r.paid]),
      [
        ["WINTER10", 5, 2],
        ["VIP2027", 0, 1],
      ]
    );
  });
});

describe("which visits are code-link opens (lib/code-link-via.ts)", () => {
  it("only our own sign-in return and Apply button are not; any other via is a real link", async () => {
    const { isCodeLinkOpen } = await import("../lib/code-link-via");
    assert.equal(isCodeLinkOpen(null), true);
    assert.equal(isCodeLinkOpen("email"), true);
    assert.equal(isCodeLinkOpen("signin"), false);
    assert.equal(isCodeLinkOpen("apply"), false);
  });
});
