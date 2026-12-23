import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ThrottleStore } from "../lib/contact-throttle";
import { CLICK_IP_DAILY_LIMIT, CLICK_LINK_DAILY_LIMIT, clientIp, referralClickSlots, referralClickThrottle } from "../lib/referral-click-throttle";

const SECRET = "test-secret";
const AT = "2027-01-02T10:00:00.000Z";
const who = { offering: "spring", referrer: "user_AAAAAAAAAAAA", ip: "198.51.100.7" };

function fakeStore(failOn?: "incr") {
  const counts = new Map<string, number>();
  const add = async (k: string, by: number) => {
    counts.set(k, (counts.get(k) ?? 0) + by);
    return counts.get(k)!;
  };
  const store = {
    incr: async (k: string) => {
      if (failOn === "incr") throw new Error("redis down");
      return add(k, 1);
    },
    decr: async (k: string) => add(k, -1),
    expire: async () => 1,
  } as unknown as ThrottleStore;
  return { counts, store };
}

describe("daily limits on counting referral clicks (lib/referral-click-throttle.ts)", () => {
  it("keys are per UTC day and hold no address", () => {
    const [ip, link] = referralClickSlots(who, AT, SECRET);
    assert.match(ip!.key, /^ap:r:ip:[0-9a-f]{32}:2027-01-02$/);
    assert.equal(link!.key, "ap:r:link:spring:user_AAAAAAAAAAAA:2027-01-02");
    assert.notEqual(referralClickSlots(who, AT, "other")[0]!.key, ip!.key);
    // One IPv6 subscriber (/64) is one address.
    const v6 = (tail: string) => referralClickSlots({ ...who, ip: `2001:db8:1:2::${tail}` }, AT, SECRET)[0]!.key;
    assert.equal(v6("1"), v6("2"));
  });

  it("limits one address over all links, and gives a refused try back", async () => {
    const { counts, store } = fakeStore();
    for (let i = 0; i < CLICK_IP_DAILY_LIMIT; i++) assert.equal(await referralClickThrottle({ ...who, offering: `c${i % 3}` }, AT, store, SECRET), "ok");
    assert.equal(await referralClickThrottle(who, AT, store, SECRET), "limit");
    const [ip, link] = referralClickSlots(who, AT, SECRET);
    assert.equal(counts.get(ip!.key), CLICK_IP_DAILY_LIMIT);
    assert.equal(counts.has(link!.key), false, "the link's own limit is untouched");
    assert.equal(await referralClickThrottle({ ...who, ip: "198.51.100.8" }, AT, store, SECRET), "ok");
    assert.equal(await referralClickThrottle(who, "2027-01-03T00:00:00.000Z", store, SECRET), "ok", "a new day");
  });

  it("limits one link over all addresses", async () => {
    const { counts, store } = fakeStore();
    const [, link] = referralClickSlots(who, AT, SECRET);
    counts.set(link!.key, CLICK_LINK_DAILY_LIMIT);
    assert.equal(await referralClickThrottle(who, AT, store, SECRET), "limit");
    assert.equal(counts.get(referralClickSlots(who, AT, SECRET)[0]!.key), 0, "the address keeps its slot");
    assert.equal(await referralClickThrottle({ ...who, offering: "fall" }, AT, store, SECRET), "ok");
  });

  it("says when Redis fails", async () => {
    const log = console.error;
    console.error = () => undefined;
    try {
      assert.equal(await referralClickThrottle(who, AT, fakeStore("incr").store, SECRET), "error");
    } finally {
      console.error = log;
    }
  });

  it("the client's address: the first forwarded one, else x-real-ip, else none", () => {
    assert.equal(clientIp(new Headers({ "x-forwarded-for": "198.51.100.7, 10.0.0.1", "x-real-ip": "10.0.0.2" })), "198.51.100.7");
    assert.equal(clientIp(new Headers({ "x-real-ip": "10.0.0.2" })), "10.0.0.2");
    assert.equal(clientIp(new Headers()), null);
  });
});
