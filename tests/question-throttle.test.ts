import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { clearQuestionLimitNotes, noteQuestionLimit, questionThrottle, releaseQuestionThrottle, throttleStore, type ThrottleStore } from "../lib/question-throttle";
import { DAILY_LIMIT } from "../lib/questions";

function fakeRedis() {
  const counts = new Map<string, number>();
  const calls: string[] = [];
  const store: ThrottleStore = {
    incr: (async (k: string) => {
      calls.push(`incr ${k}`);
      const n = (counts.get(k) ?? 0) + 1;
      counts.set(k, n);
      return n;
    }) as never,
    decr: (async (k: string) => {
      calls.push(`decr ${k}`);
      const n = (counts.get(k) ?? 0) - 1;
      counts.set(k, n);
      return n;
    }) as never,
    expire: (async (k: string) => {
      calls.push(`expire ${k}`);
      return 1;
    }) as never,
  };
  return { store, counts, calls };
}

const AT = "2027-03-02T10:00:00.000Z";

describe("help question throttle, before any GitHub call (#103)", () => {
  beforeEach(() => clearQuestionLimitNotes());

  it("with Redis: a counter per offering, person and UTC day refuses past the daily limit", async () => {
    const r = fakeRedis();
    for (let i = 0; i < DAILY_LIMIT; i++) assert.equal(await questionThrottle("spring-2027", "pat@example.com", AT, r.store), "ok");
    assert.equal(await questionThrottle("spring-2027", "Pat@Example.com", AT, r.store), "limit");
    // Repeats on this server don't even reach Redis.
    const before = r.calls.length;
    assert.equal(await questionThrottle("spring-2027", "pat@example.com", "2027-03-02T23:59:00.000Z", r.store), "limit");
    assert.equal(r.calls.length, before);
    // Another day, offering or person is counted apart.
    assert.equal(await questionThrottle("spring-2027", "pat@example.com", "2027-03-03T00:00:00.000Z", r.store), "ok");
    assert.equal(await questionThrottle("other-course", "pat@example.com", AT, r.store), "ok");
    assert.equal(await questionThrottle("spring-2027", "sam@example.com", AT, r.store), "ok");
    // Every key expires, and none holds an email.
    assert.ok(r.calls.filter((c) => c.startsWith("incr")).length === r.calls.filter((c) => c.startsWith("expire")).length);
    assert.ok([...r.counts.keys()].every((k) => k.startsWith("ap:q:") && !/pat|sam|example/i.test(k)));
  });

  it("without Redis: everything goes on until the writer reports the limit, then repeats stop here", async () => {
    assert.equal(throttleStore({}), null);
    for (let i = 0; i < DAILY_LIMIT + 3; i++) assert.equal(await questionThrottle("spring-2027", "pat@example.com", AT, null), "ok");
    noteQuestionLimit("spring-2027", "pat@example.com", AT);
    assert.equal(await questionThrottle("spring-2027", "pat@example.com", AT, null), "limit");
    assert.equal(await questionThrottle("spring-2027", "pat@example.com", "2027-03-03T08:00:00.000Z", null), "ok");
  });

  it("a Redis error lets the question through (the files still hold the limit)", async () => {
    const broken: ThrottleStore = { incr: (async () => Promise.reject(new Error("down"))) as never, decr: (async () => Promise.reject(new Error("down"))) as never, expire: (async () => 1) as never };
    assert.equal(await questionThrottle("spring-2027", "pat@example.com", AT, broken), "ok");
    await releaseQuestionThrottle("spring-2027", "pat@example.com", AT, broken); // errors ignored
  });

  it("a try that could not be recorded is given back: after an outage the person still has the full day", async () => {
    const r = fakeRedis();
    // Five tries fail (GitHub down) and are released; then the full daily limit still goes through.
    for (let i = 0; i < 5; i++) {
      assert.equal(await questionThrottle("spring-2027", "pat@example.com", AT, r.store), "ok");
      await releaseQuestionThrottle("spring-2027", "pat@example.com", AT, r.store);
    }
    for (let i = 0; i < DAILY_LIMIT; i++) assert.equal(await questionThrottle("spring-2027", "pat@example.com", AT, r.store), "ok");
    assert.equal(await questionThrottle("spring-2027", "pat@example.com", AT, r.store), "limit");
  });

  it("a release never takes the counter below 0 (e.g. the key expired meanwhile)", async () => {
    const r = fakeRedis();
    await releaseQuestionThrottle("spring-2027", "pat@example.com", AT, r.store);
    assert.deepEqual([...r.counts.values()], [0]);
    await releaseQuestionThrottle("spring-2027", "pat@example.com", AT, null); // no Redis: nothing to do
  });
});
