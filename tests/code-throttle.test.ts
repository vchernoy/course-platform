import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { codesWorked, DISTINCT_CODES_PER_HOUR, mayTryCodes, noteWrongCodes, WRONG_CODES_ALERT, type CodeThrottleStore } from "../lib/code-throttle";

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

  it("allows codes without Redis or without codes; refuses them when Redis is configured but fails", async (t) => {
    t.mock.method(console, "error", () => {});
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
    assert.equal(await mayTryCodes("user_a", ["X"], failing), null);
    assert.equal(await mayTryCodes("user_a", [], failing), true);
    await codesWorked("user_a", ["X"], failing);
    await codesWorked("user_a", ["X"], null);
  });
});

describe("many codes that don't work for one course in an hour", () => {
  // Simulates the Lua script: 0 once the number was reached, else SADD and EXPIRE; 1 for the first
  // call of the hour that reaches it (SET NX of the second key), 2 for one that reaches it later.
  function counter() {
    const sets = new Map<string, Set<string>>();
    const alerted = new Map<string, string>();
    const ttl = new Map<string, number>();
    const store = {
      eval: async (_script: string, [key, alertedKey]: string[], [limit, seconds, call, ...tries]: string[]) => {
        if (alerted.get(alertedKey!) === call) return 1;
        const set = sets.get(key!) ?? new Set<string>();
        sets.set(key!, set);
        if (set.size >= Number(limit)) return 0;
        for (const t of tries) set.add(t);
        ttl.set(key!, Number(seconds));
        if (set.size < Number(limit)) return 0;
        if (alerted.has(alertedKey!)) return 2;
        alerted.set(alertedKey!, call!);
        return 1;
      },
    } as unknown as CodeThrottleStore;
    const alerts: { title: string; details?: Record<string, string | undefined> }[] = [];
    const alert = (async (a: (typeof alerts)[number]) => {
      alerts.push(a);
      return [];
    }) as never;
    return { sets, ttl, alerts, store, alert };
  }
  const at = (iso: string) => Date.parse(iso);

  it("alerts the owner once an hour, from 100 different tries over all users", async () => {
    const c = counter();
    const note = (slug: string, user: string, list: string[], iso: string) => noteWrongCodes(slug, user, list, { store: c.store, alert: c.alert, now: at(iso) });
    for (let u = 0; u < 9; u++) for (let i = 0; i < 11; i++) await note("course-a", `user_${u}`, [`C${i}`], "2027-03-02T10:05:00Z");
    // The same code by the same user again (a reload), in any case, is not another try.
    await note("course-a", "user_0", ["c0"], "2027-03-02T10:06:00Z");
    assert.equal(c.alerts.length, 0);
    await note("course-a", "user_9", ["X1", "X2"], "2027-03-02T10:59:00Z");
    assert.equal(c.alerts.length, 1);
    assert.equal(c.alerts[0]!.details?.Offering, "course-a");
    // Neither the codes nor who tried them.
    assert.doesNotMatch(JSON.stringify(c.alerts[0]), /user_|X1|C0/);
    for (let i = 0; i < 50; i++) await note("course-a", "user_10", [`D${i}`], "2027-03-02T10:59:30Z");
    assert.equal(c.alerts.length, 1);
    assert.ok([...c.sets.values()].every((s) => s.size <= WRONG_CODES_ALERT + 5));
    // Another course, or the next hour, starts from zero.
    await note("course-b", "user_9", ["X1"], "2027-03-02T10:59:00Z");
    await note("course-a", "user_9", ["X1"], "2027-03-02T11:00:00Z");
    assert.equal(c.alerts.length, 1);
    assert.deepEqual([...new Set(c.ttl.values())], [7200]);
  });

  it("the same codes tried on several courses alert once in the hour, and again in the next", async (t) => {
    const c = counter();
    const warn = t.mock.method(console, "warn", () => {});
    const round = async (slug: string, iso: string) => {
      for (let u = 0; u < WRONG_CODES_ALERT / 2; u++) await noteWrongCodes(slug, `user_${u}`, ["OLD10", "OLD20"], { store: c.store, alert: c.alert, now: at(iso) });
    };
    for (const slug of ["course-a", "course-b", "course-c"]) await round(slug, "2027-03-02T10:30:00Z");
    assert.deepEqual(c.alerts.map((a) => a.details?.Offering), ["course-a"]);
    // The others are in the server log, once each, without the codes or who tried them.
    for (const slug of ["course-b", "course-c"]) await noteWrongCodes(slug, "user_late", ["OLD30"], { store: c.store, alert: c.alert, now: at("2027-03-02T10:50:00Z") });
    const logged = warn.mock.calls.map((call) => String(call.arguments[0]));
    assert.deepEqual(logged.map((line) => line.split(":")[0]), ["[discounts] course-b", "[discounts] course-c"]);
    assert.doesNotMatch(logged.join("\n"), /user_|OLD/);
    await round("course-b", "2027-03-02T11:30:00Z");
    assert.deepEqual(c.alerts.map((a) => a.details?.Offering), ["course-a", "course-b"]);
  });

  it("still alerts when the answer to the call that reached the number is lost", async () => {
    const c = counter();
    let lose = true;
    const run = c.store.eval.bind(c.store) as (...a: unknown[]) => Promise<unknown>;
    const flaky = {
      eval: async (...a: unknown[]) => {
        const reply = await run(...a);
        if (reply === 1 && lose) {
          lose = false;
          throw new Error("no answer in time");
        }
        return reply;
      },
    } as unknown as CodeThrottleStore;
    await noteWrongCodes("course-a", "user_a", codes(WRONG_CODES_ALERT), { store: flaky, alert: c.alert });
    assert.equal(lose, false);
    assert.equal(c.alerts.length, 1);
  });

  it("never gets in the buyer's way: no codes, no Redis, a failing Redis or a failing alert", async (t) => {
    t.mock.method(console, "error", () => {});
    const c = counter();
    await noteWrongCodes("course-a", "user_a", [], { store: c.store, alert: c.alert });
    assert.equal(c.sets.size, 0);
    await noteWrongCodes("course-a", "user_a", ["X"], { store: null, alert: c.alert });
    const boom = async () => {
      throw new Error("down");
    };
    await noteWrongCodes("course-a", "user_a", ["X"], { store: { eval: boom } as unknown as CodeThrottleStore, alert: c.alert });
    await noteWrongCodes("course-a", "user_a", codes(WRONG_CODES_ALERT), { store: c.store, alert: boom as never });
    assert.equal(c.alerts.length, 0);
  });
});
