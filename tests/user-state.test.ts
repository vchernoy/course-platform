/** Per-person state in Redis keyed by email, with Clerk metadata as fallback (lib/user-state.ts) and the daily backup (lib/user-state-backup.ts). */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  alertUserState,
  everyonesState,
  listPeople,
  mergeConservative,
  mergeStateField,
  mergePatch,
  patchState,
  PEOPLE_SET,
  personKey,
  readState,
  resetUserStateAlerts,
  sweepClerkUsers,
  upstashUserState,
  userStateStore,
  CAS_SCRIPT,
  type CasChange,
  type CasMeta,
  type ClerkLike,
  type UserStateRedis,
} from "../lib/user-state";
import { redisFromEnv } from "../lib/redis-env";
import { backupForCustomer, backupUserState, BACKUP_PATH, parseBackup, restoreUserState, serializeBackup } from "../lib/user-state-backup";
import { gitBlobSha, putEnrollmentsFile } from "../lib/enrollment-writer";
import { upstashCourseLog } from "../lib/course-log";
import type { writeDailyCopies } from "../lib/log-branch";
import { FakeUpstash } from "./course-log-redis";
import { cancelledOverPatch, cancelledPatch, closurePatch, paymentPatch } from "../lib/zoom-join";
import { linkedUsers } from "../lib/telegram-deps";
import { zoomPayments } from "../lib/zoom";
import { progressPatch, parseProgress } from "../lib/progress";
import { SELFTEST_REDIS_BUDGET_BYTES, withResult } from "../lib/self-test-results";

/** An in-memory Redis with the same semantics as the real adapter, plus failure switches. */
class FakeRedis implements UserStateRedis {
  hashes = new Map<string, Map<string, string>>();
  sets = new Map<string, Set<string>>();
  casCalls = 0;
  failReads = false;
  failWrites = false;
  /** Runs between a read and the compare-and-set (to simulate a concurrent writer). */
  beforeCas: (() => Promise<void>) | null = null;

  private h(key: string) {
    let m = this.hashes.get(key);
    if (!m) this.hashes.set(key, (m = new Map()));
    return m;
  }
  async hmget(key: string, fields: readonly string[]) {
    if (this.failReads) throw new Error("redis down");
    await Promise.resolve();
    const m = this.hashes.get(key);
    return fields.map((f) => m?.get(f) ?? null);
  }
  async hmgetMany(keys: readonly string[], fields: readonly string[]) {
    return Promise.all(keys.map((k) => this.hmget(k, fields)));
  }
  async cas(key: string, changes: readonly CasChange[], meta: CasMeta) {
    if (this.failWrites) throw new Error("redis write refused");
    const hook = this.beforeCas;
    if (hook) {
      this.beforeCas = null;
      await hook();
    }
    this.casCalls++;
    const m = this.h(key);
    if (changes.some((c) => (m.get(c.field) ?? null) !== c.expected)) return false;
    for (const c of changes) if (c.next !== null) m.set(c.field, c.next);
    m.set("updatedAt", meta.updatedAt);
    if (!m.has("email")) m.set("email", meta.email);
    if (meta.clerkId) m.set("clerkId", meta.clerkId);
    let s = this.sets.get(PEOPLE_SET);
    if (!s) this.sets.set(PEOPLE_SET, (s = new Set()));
    s.add(key);
    return true;
  }
  async smembers(set: string) {
    if (this.failReads) throw new Error("redis down");
    return [...(this.sets.get(set) ?? [])];
  }
  field(email: string, field: string): unknown {
    const raw = this.hashes.get(personKey(email))?.get(field);
    return raw === undefined ? undefined : JSON.parse(raw);
  }
}

const verified = (email: string) => ({ emailAddress: email, verification: { status: "verified" } });
function clerkUser(id: string, email: string | null, privateMetadata: Record<string, unknown> = {}): ClerkLike {
  const addr = email ? verified(email) : null;
  return { id, privateMetadata, primaryEmailAddress: addr, emailAddresses: addr ? [addr] : [] };
}

const A = "user_aaaaaaaaaaaa";
const B = "user_bbbbbbbbbbbb";
const EMAIL = "student@example.com";

describe("merging", () => {
  it("never moves Telegram memberships onto another Telegram account", () => {
    const a = { id: 111, chats: { "-1": "course-a" } };
    const b = { id: 222, chats: { "-2": "course-b" } };
    assert.deepEqual(mergeStateField("telegram", a, b), a);
    assert.deepEqual(mergeStateField("telegram", a, { id: 111, chats: { "-2": "course-b" } }), { id: 111, chats: { "-1": "course-a", "-2": "course-b" } });
  });

  it("payment merges keep the later refund and closure times", () => {
    const old = { c: { paid: ["s1"], refunded: ["s0"], refundedAt: "2026-01-01T00:00:00.000Z", closedAt: "2026-03-01T00:00:00.000Z" } };
    const fresh = { c: { paid: [], refunded: ["s1"], refundedAt: "2026-06-01T00:00:00.000Z", closedAt: "2026-02-01T00:00:00.000Z" } };
    assert.deepEqual(mergeConservative(old, fresh, true), {
      c: { paid: ["s1"], refunded: ["s0", "s1"], refundedAt: "2026-06-01T00:00:00.000Z", closedAt: "2026-03-01T00:00:00.000Z" },
    });
  });

  it("mergePatch works like Clerk metadata: objects merge, null removes, arrays replace", () => {
    const cur = { a: { x: 1, y: 2 }, list: [1, 2], keep: true };
    assert.deepEqual(mergePatch(cur, { a: { y: null, z: 3 }, list: [3] }), { a: { x: 1, z: 3 }, list: [3], keep: true });
    assert.deepEqual(mergePatch(cur, { a: null }), { list: [1, 2], keep: true });
    assert.equal(mergePatch(cur, null), undefined);
    assert.deepEqual(mergePatch(undefined, { a: { b: null } }), { a: {} });
    // A "__proto__" key stays a plain key.
    const evil = mergePatch({}, JSON.parse('{"__proto__": {"polluted": 1}}')) as Record<string, unknown>;
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.ok(Object.hasOwn(evil, "__proto__"));
  });

  it("mergeConservative fills gaps and never overwrites; payment lists are joined", () => {
    assert.deepEqual(mergeConservative({ a: 1, n: { x: 1 } }, { a: 2, b: 3, n: { x: 2, y: 4 } }), { a: 1, b: 3, n: { x: 1, y: 4 } });
    assert.deepEqual(mergeConservative(undefined, { a: 1 }), { a: 1 });
    assert.deepEqual(mergeConservative({ c: { paid: ["s1"] } }, { c: { paid: ["s2", "s1"] } }), { c: { paid: ["s1"] } });
    assert.deepEqual(mergeConservative({ c: { paid: ["s1"] } }, { c: { paid: ["s2", "s1"] } }, true), { c: { paid: ["s1", "s2"] } });
  });
});

describe("user state", () => {
  let store: FakeRedis;
  beforeEach(() => {
    store = new FakeRedis();
    resetUserStateAlerts();
  });

  it("without Redis: reads and writes the Clerk metadata as before", async () => {
    const user = clerkUser(A, EMAIL, { progress: { c1: { p1: 1 } }, other: 1 });
    assert.deepEqual(await readState(user, ["progress", "selftests"], { store: null }), { progress: { c1: { p1: 1 } } });
    const writes: unknown[] = [];
    const r = await patchState(user, "progress", (stored) => progressPatch(stored, "c1", "p2", true, ["p1", "p2"]), {
      store: null,
      updateClerk: async (id, meta) => void writes.push([id, meta]),
    });
    assert.deepEqual(writes, [[A, { progress: { c1: { p2: 1 } } }]]);
    assert.deepEqual(parseProgress(r.after), { c1: ["p1", "p2"] });
  });

  it("a user without a verified email stays on Clerk metadata even with Redis", async () => {
    const user = clerkUser(A, null, { telegram: { id: 5, linkedAt: "2026-01-01T00:00:00.000Z" } });
    const writes: unknown[] = [];
    assert.deepEqual(await readState(user, ["telegram"], { store }), { telegram: { id: 5, linkedAt: "2026-01-01T00:00:00.000Z" } });
    await patchState(user, "telegram", () => ({ username: "x" }), { store, updateClerk: async (id, meta) => void writes.push([id, meta]) });
    assert.equal(writes.length, 1);
    assert.equal(store.hashes.size, 0);
  });

  it("migrates the Clerk metadata on first read, once, without touching Clerk", async () => {
    const meta = { progress: { c1: { p1: 1 } }, telegram: { id: 7, linkedAt: "2026-01-01T00:00:00.000Z" }, unrelated: "x" };
    const user = clerkUser(A, " Student@Example.com ", meta);
    const state = await readState(user, ["progress", "telegram", "selftests"], { store });
    assert.deepEqual(state, { progress: { c1: { p1: 1 } }, telegram: { id: 7, linkedAt: "2026-01-01T00:00:00.000Z" } });
    const key = personKey(EMAIL);
    assert.match(key, /^ap:user:[0-9a-f]{64}$/);
    assert.ok(!key.includes("example"));
    assert.equal(store.hashes.get(key)!.get("email"), EMAIL);
    assert.deepEqual(Object.keys(store.field(EMAIL, "migrated") as object), [A]);
    assert.deepEqual(store.field(EMAIL, "unrelated"), undefined);
    assert.ok(store.sets.get(PEOPLE_SET)!.has(key));
    assert.deepEqual(user.privateMetadata, meta); // Clerk copy left as it was
    const calls = store.casCalls;
    await readState(user, ["progress"], { store });
    assert.equal(store.casCalls, calls, "a second read migrates nothing");
  });

  it("a read that lost the migration race still returns the migrated state", async () => {
    const user = clerkUser(A, EMAIL, { progress: { course: { lesson: 1 } } });
    store.beforeCas = async () => {
      await readState(user, ["progress"], { store });
    };
    assert.deepEqual(await readState(user, ["progress"], { store }), { progress: { course: { lesson: 1 } } });
  });

  it("lists Redis people for the Telegram cleanup by their unique key, even when two share a Clerk id", async () => {
    for (const email of ["old@example.com", "new@example.com"]) {
      await patchState({ email, clerkId: A }, "telegram", () => ({ id: email.length, linkedAt: "2026-01-01T00:00:00.000Z", chats: { "-1": "c" } }), { store });
    }
    const users = await linkedUsers(10, { store, users: async () => [] });
    assert.equal(users.length, 2);
    assert.deepEqual(users.map((u) => u.id).sort(), [personKey("new@example.com"), personKey("old@example.com")].sort());
    // The name on the listed account comes along (#400); an account without one has none.
    const account = { ...clerkUser(A, "new@example.com", {}), firstName: "Ann", lastName: "Lee" };
    assert.deepEqual((await linkedUsers(10, { store, users: async () => [account] })).map((u) => u.name), ["Ann Lee", "Ann Lee"]);
  });

  it("a migration that lost the race never replays stale Clerk metadata over a later change", async () => {
    const meta = { progress: { course: { lesson: 1 } } };
    const user = clerkUser(A, EMAIL, meta);
    // Request 2 has read the unmigrated hash; before its write, request 1 migrates and the person unmarks the lesson.
    store.beforeCas = async () => {
      await readState(user, ["progress"], { store });
      await patchState(user, "progress", () => ({ course: { lesson: null } }), { store });
    };
    await readState(user, ["progress"], { store });
    assert.deepEqual(store.field(EMAIL, "progress"), { course: {} });
  });

  it("migration never overwrites what Redis already has; a second account with the same email is merged conservatively", async () => {
    // Redis already has newer progress (written after an earlier migration).
    await patchState(clerkUser(A, EMAIL), "progress", () => ({ c1: { p9: 1 } }), { store });
    const userB = clerkUser(B, EMAIL, {
      progress: { c1: { p1: 1 }, c2: { q1: 1 } },
      zoomPayments: { c1: { paid: ["cs_old"], refunded: [] } },
    });
    await patchState(clerkUser(A, EMAIL, { zoomPayments: { c1: { paid: ["cs_new"], refunded: ["cs_new"] } } }), "selftests", () => null, { store });
    const state = await readState(userB, ["progress", "zoomPayments"], { store });
    assert.deepEqual(state.progress, { c1: { p9: 1, p1: 1 }, c2: { q1: 1 } });
    // Payment sessions from both accounts are kept.
    assert.deepEqual(zoomPayments(state, "c1").paid.sort(), ["cs_new", "cs_old"]);
    assert.deepEqual(zoomPayments(state, "c1").refunded, ["cs_new"]);
    assert.deepEqual(Object.keys(store.field(EMAIL, "migrated") as object).sort(), [A, B]);
  });

  it("a Redis read error falls back to the Clerk metadata (or throws when strict)", async () => {
    store.failReads = true;
    const user = clerkUser(A, EMAIL, { selftests: { c1: { abcdef0123: [1, 2, 3] } } });
    assert.deepEqual(await readState(user, ["selftests"], { store }), { selftests: { c1: { abcdef0123: [1, 2, 3] } } });
    await assert.rejects(readState(user, ["zoomPayments"], { store, strict: true }), /redis down/);
  });

  it("a Redis write error fails the save (the caller's error path)", async () => {
    store.failWrites = true;
    const user = clerkUser(A, EMAIL);
    await assert.rejects(patchState(user, "progress", () => ({ c1: { p1: 1 } }), { store }), /refused/);
  });

  it("telegram: patches deep-merge and null removes a key", async () => {
    const user = clerkUser(A, EMAIL);
    await patchState(user, "telegram", () => ({ id: 1, username: "a", linkedAt: "2026-01-01T00:00:00.000Z" }), { store });
    await patchState(user, "telegram", () => ({ chats: { "-1001": "c1", "-1002": "c2" } }), { store });
    await patchState(user, "telegram", () => ({ chats: { "-1001": null } }), { store });
    assert.deepEqual(store.field(EMAIL, "telegram"), { id: 1, username: "a", linkedAt: "2026-01-01T00:00:00.000Z", chats: { "-1002": "c2" } });
    // Relinking another Telegram account drops the chats.
    await patchState(user, "telegram", () => ({ id: 2, username: null, chats: null }), { store });
    assert.deepEqual(store.field(EMAIL, "telegram"), { id: 2, linkedAt: "2026-01-01T00:00:00.000Z" });
    assert.equal(store.hashes.get(personKey(EMAIL))!.get("clerkId"), A);
  });

  it("zoom payments: concurrent webhooks both land, and a retry is a no-op", async () => {
    const user = clerkUser(A, EMAIL);
    const at = "2026-12-01T00:00:00.000Z";
    // Another webhook records cs_2 between this one's read and its write.
    store.beforeCas = async () => {
      await patchState(user, "zoomPayments", (s) => paymentPatch(s, "c1", "paid", "cs_2", at), { store });
    };
    await patchState(user, "zoomPayments", (s) => paymentPatch(s, "c1", "paid", "cs_1", at), { store });
    const state = zoomPayments({ zoomPayments: store.field(EMAIL, "zoomPayments") }, "c1");
    assert.deepEqual(state.paid.sort(), ["cs_1", "cs_2"]);
    const calls = store.casCalls;
    const again = await patchState(user, "zoomPayments", (s) => paymentPatch(s, "c1", "paid", "cs_1", at), { store });
    assert.equal(store.casCalls, calls, "already recorded: nothing written");
    assert.deepEqual(zoomPayments({ zoomPayments: again.after }, "c1").paid.sort(), ["cs_1", "cs_2"]);
    // A refund and an owner's closure, then access given back (closedAt removed, wasClosed kept).
    await patchState(user, "zoomPayments", (s) => paymentPatch(s, "c1", "refunded", "cs_1", at), { store });
    await patchState(user, "zoomPayments", (s) => closurePatch(s, "c1", true, at), { store });
    await patchState(user, "zoomPayments", (s) => closurePatch(s, "c1", false, at), { store });
    const z = zoomPayments({ zoomPayments: store.field(EMAIL, "zoomPayments") }, "c1");
    assert.deepEqual(z.refunded, ["cs_1"]);
    assert.equal(z.closedAt, undefined);
    assert.equal(z.wasClosed, true);
  });

  it("cancelled Zoom registrations are remembered per meeting, next to the payments, until they're over", async () => {
    const user = clerkUser(A, EMAIL);
    const [t1, t2] = ["2026-12-01T00:00:00.000Z", "2026-12-02T00:00:00.000Z"];
    const now = () => zoomPayments({ zoomPayments: store.field(EMAIL, "zoomPayments") }, "c1");
    await patchState(user, "zoomPayments", (s) => paymentPatch(s, "c1", "paid", "cs_1", t1), { store });
    await patchState(user, "zoomPayments", (s) => cancelledPatch(s, "c1", "83212345678", ["r1"], t1), { store });
    await patchState(user, "zoomPayments", (s) => cancelledPatch(s, "c1", "83212345678", ["r1", "r2"], t2), { store });
    // Later payments and closures keep it.
    await patchState(user, "zoomPayments", (s) => paymentPatch(s, "c1", "paid", "cs_2", t2), { store });
    await patchState(user, "zoomPayments", (s) => closurePatch(s, "c1", true, t2), { store });
    assert.deepEqual({ ...now().cancelled }, { "83212345678": { ids: ["r1", "r2"], at: t2 } });
    // Forgetting the first cancellation doesn't forget the newer one.
    await patchState(user, "zoomPayments", (s) => cancelledOverPatch(s, "c1", "83212345678", t1), { store });
    assert.ok(now().cancelled);
    await patchState(user, "zoomPayments", (s) => cancelledOverPatch(s, "c1", "83212345678", t2), { store });
    assert.equal(now().cancelled, undefined);
    assert.deepEqual(now().paid, ["cs_1", "cs_2"]);
  });

  it("gives up (throws) when writes keep colliding", async () => {
    const user = clerkUser(A, EMAIL);
    let n = 0;
    const collide = async () => {
      await store.cas(personKey(EMAIL), [{ field: "progress", expected: (await store.hmget(personKey(EMAIL), ["progress"]))[0] ?? null, next: JSON.stringify({ n: n++ }) }], { email: EMAIL, updatedAt: "t" });
      store.beforeCas = collide;
    };
    store.beforeCas = collide;
    await assert.rejects(patchState(user, "progress", () => ({ c1: { p1: 1 } }), { store }), /concurrent updates/);
    store.beforeCas = null;
  });

  it("the sweep migrates everyone not yet in Redis; reports list Redis people and Clerk-only users", async () => {
    const users = [
      clerkUser(A, "one@example.com", { selftests: { c1: { abcdef0123: [1, 2, 3] } } }),
      clerkUser(B, "two@example.com", {}),
      clerkUser("user_cccccccccccc", null, { selftests: { c1: { abcdef0123: [2, 2, 3] } } }),
    ];
    const swept = await sweepClerkUsers(store, users);
    assert.equal(swept.migrated, 1);
    assert.equal(swept.clerkOnly.length, 1);
    assert.equal((await sweepClerkUsers(store, users)).migrated, 0);
    const all = await everyonesState(["selftests"], { store, users: async () => users });
    assert.equal(all.length, 2);
    assert.deepEqual(all.map((p) => p.email), ["one@example.com", null]);
    const listed = await listPeople(store, ["selftests"]);
    assert.equal(listed[0]!.clerkId, A);
  });
});

describe("Upstash adapter", () => {
  it("is off without the Redis env", () => {
    assert.equal(redisFromEnv({}), null);
    assert.equal(userStateStore({}), null);
  });

  it("passes raw strings to HMGET, EVAL and pipelines", async () => {
    const evals: unknown[] = [];
    const fake = {
      hmget: async (_key: string, ...fields: string[]) => fields.map((f) => (f === "progress" ? '{"c":{"p":1}}' : null)),
      eval: async (script: string, keys: string[], args: string[]) => {
        evals.push({ script, keys, args });
        return 1;
      },
      smembers: async () => ["ap:user:x"],
      pipeline: () => {
        const q: string[][] = [];
        const p = { hmget: (_k: string, ...f: string[]) => (q.push(f), p), exec: async () => q.map((f) => f.map(() => null)) };
        return p;
      },
    };
    const a = upstashUserState(fake as unknown as Parameters<typeof upstashUserState>[0]);
    assert.deepEqual(await a.hmget("k", ["progress", "migrated"]), ['{"c":{"p":1}}', null]);
    assert.deepEqual(await a.hmgetMany(["k1", "k2"], ["email"]), [[null], [null]]);
    assert.equal(await a.cas("k", [{ field: "progress", expected: null, next: "{}" }, { field: "migrated", expected: "{}", next: null }], { email: EMAIL, updatedAt: "t" }), true);
    assert.deepEqual(evals, [{ script: CAS_SCRIPT, keys: ["k", PEOPLE_SET], args: ["2", "progress", "1", "", "{}", "migrated", "0", "{}", "", "t", EMAIL, ""] }]);
    assert.deepEqual(await a.smembers(PEOPLE_SET), ["ap:user:x"]);
  });
});

describe("user state backup", () => {
  const people = [
    {
      email: "one@example.com",
      values: {
        progress: { "acme-course": { p1: 1 }, "other-course": { q1: 1 } },
        selftests: { "other-course": { abcdef0123: [1, 2, 3] } },
        lastPages: { "acme-course": "p2", "other-course": "q1" },
        telegram: { id: 1, linkedAt: "2026-01-01T00:00:00.000Z", chats: { "-1001234567891": "acme-course", "-1001234567892": "other-course" } },
        zoomPayments: { "acme-course": { paid: ["cs_1"], refunded: [] } },
        referrals: { "other-course": { first: { referrer: "user_rrrrrrrrrrrr", at: 1 }, last: { referrer: "user_rrrrrrrrrrrr", at: 1 } } },
      },
    },
    { email: "two@example.com", values: { progress: { "other-course": { q1: 1 } }, telegram: { id: 2, linkedAt: "2026-01-01T00:00:00.000Z" } } },
  ];

  it("keeps only the customer's offerings, and people with something for it", () => {
    const acme = backupForCustomer("acme", new Set(["acme-course"]), people);
    assert.deepEqual(acme.people, [
      {
        email: "one@example.com",
        progress: { "acme-course": { p1: 1 } },
        lastPages: { "acme-course": "p2" },
        zoomPayments: { "acme-course": { paid: ["cs_1"], refunded: [] } },
        telegram: { id: 1, linkedAt: "2026-01-01T00:00:00.000Z", chats: { "-1001234567891": "acme-course" } },
      },
    ]);
    const other = backupForCustomer("other", new Set(["other-course"]), people);
    assert.deepEqual(
      other.people.map((p) => p.email),
      ["one@example.com", "two@example.com"]
    );
    // A Telegram link without a group of this customer's is left out.
    assert.equal(other.people[1]!.telegram, undefined);
    assert.equal(backupForCustomer("none", new Set(["nope"]), people).people.length, 0);
  });

  it("writes each customer's own dated copy", async () => {
    const store = new FakeRedis();
    for (const p of people) {
      for (const [f, v] of Object.entries(p.values)) await patchState({ email: p.email, clerkId: "" }, f as "progress", () => v, { store });
    }
    const files = new Map<string, string>();
    const write: typeof writeDailyCopies = async (customer, day, copies) => {
      const had = files.size > 1;
      for (const c of copies) files.set(`${customer}/${c.kind}/${day}`, c.body);
      return { result: had ? "replaced" : "created", shrunk: had ? ["user-state"] : [] };
    };
    const customers = () => [
      { id: "acme", offerings: ["acme-course"] },
      { id: "other", offerings: ["other-course"] },
    ];
    const first = await backupUserState(store, { customers, write, day: "2027-03-14" });
    assert.deepEqual(first, [
      { customer: "acme", people: 1, result: "created" },
      { customer: "other", people: 2, result: "created" },
    ]);
    const again = await backupUserState(store, { customers, write, day: "2027-03-15" });
    assert.deepEqual(again.map((r) => [r.result, r.shrunk]), [["replaced", ["user-state"]], ["replaced", ["user-state"]]]);
    assert.deepEqual([...files.keys()], ["acme/user-state/2027-03-14", "other/user-state/2027-03-14", "acme/user-state/2027-03-15", "other/user-state/2027-03-15"]);
    assert.ok(!files.get("acme/user-state/2027-03-14")!.includes("two@example.com"));

    // One customer's failure doesn't stop the next one; without a users repository it is skipped.
    const failing = await backupUserState(store, {
      customers,
      write: async (customer) => {
        throw new Error(customer === "acme" ? "GitHub: replacing the branch failed for acme/users (HTTP 403)" : 'customer other has no source with "enrollments:" in sources.yaml');
      },
    });
    assert.match(failing[0]!.error!, /HTTP 403/);
    assert.match(failing[1]!.skipped!, /no users repository/);

    // Restore into an empty Redis: everything back; a second run changes nothing.
    const fresh = new FakeRedis();
    const backup = parseBackup(files.get("other/user-state/2027-03-15")!);
    const r1 = await restoreUserState(fresh, backup);
    assert.equal(r1.people, 2);
    assert.ok(r1.fieldsChanged >= 3);
    assert.deepEqual(fresh.field("two@example.com", "progress"), { "other-course": { q1: 1 } });
    assert.deepEqual(fresh.field("one@example.com", "lastPages"), { "other-course": "q1" });
    assert.equal((await restoreUserState(fresh, backup)).fieldsChanged, 0);
    assert.throws(() => parseBackup('{"version":2}'), /not a user state backup/);
  });

  it("the course logs go along, each customer's own; a failure to read them doesn't hold up the rest", async () => {
    const store = new FakeRedis();
    await patchState({ email: EMAIL, clerkId: "" }, "progress", () => ({ "acme-course": { p1: 1 } }), { store });
    const redis = new FakeUpstash();
    const courseLog = upstashCourseLog(redis.client);
    await courseLog.record("acme-course", EMAIL, { kind: "page", page: "p1" }, Date.now());
    await courseLog.record("other-course", EMAIL, { kind: "page", page: "q1" }, Date.now());
    const written = new Map<string, string>();
    const write: typeof writeDailyCopies = async (customer, _day, copies) => {
      for (const c of copies) written.set(`${customer}/${c.kind}`, c.body);
      return { result: "created", shrunk: [] };
    };
    const customers = () => [{ id: "acme", offerings: ["acme-course"] }];
    assert.deepEqual(await backupUserState(store, { customers, write, courseLog }), [{ customer: "acme", people: 1, logs: 1, result: "created" }]);
    assert.deepEqual([...written.keys()], ["acme/user-state", "acme/course-log"]);
    assert.ok(!written.get("acme/course-log")!.includes("other-course"));

    written.clear();
    redis.fail = new Error("down");
    const [r] = await backupUserState(store, { customers, write, courseLog });
    assert.equal(r!.error, "course logs not copied: Error: down");
    assert.deepEqual([...written.keys()], ["acme/user-state"]);
  });

  it("a refused course-log file doesn't cost the state's copy", async () => {
    const store = new FakeRedis();
    await patchState({ email: EMAIL, clerkId: "" }, "progress", () => ({ "acme-course": { p1: 1 } }), { store });
    const courseLog = upstashCourseLog(new FakeUpstash().client);
    await courseLog.record("acme-course", EMAIL, { kind: "page", page: "p1" }, Date.now());
    const written: string[][] = [];
    const write: typeof writeDailyCopies = async (_customer, _day, copies) => {
      if (copies.some((c) => c.kind === "course-log")) throw new Error("GitHub: storing a copy failed for acme/users (HTTP 413)");
      written.push(copies.map((c) => c.kind));
      return { result: "replaced", shrunk: [] };
    };
    const customers = () => [{ id: "acme", offerings: ["acme-course"] }];
    assert.deepEqual(await backupUserState(store, { customers, write, courseLog }), [
      { customer: "acme", people: 1, result: "replaced", error: "course logs not copied: Error: GitHub: storing a copy failed for acme/users (HTTP 413)" },
    ]);
    assert.deepEqual(written, [["user-state"]]);
    // No users repository at all is still only skipped.
    const none: typeof writeDailyCopies = async () => {
      throw new Error('customer acme has no source with "enrollments:" in sources.yaml');
    };
    assert.match((await backupUserState(store, { customers, write: none, courseLog }))[0]!.skipped!, /no users repository/);
  });

  it("a class whose logs expired together is no loss, an emptied Redis is", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "backup-expiry-"));
    for (const dir of ["config", "users"]) fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, "config/sources.yaml"), "customers:\n  - id: acme\n    sources:\n      - dir: users\n        enrollments: true\n");
    try {
      const store = new FakeRedis();
      const redis = new FakeUpstash();
      const courseLog = upstashCourseLog(redis.client);
      for (let i = 0; i < 20; i++) await courseLog.record("acme-course", `s${i}@example.com`, { kind: "page", page: "p1" }, Date.now());
      const run = (day: string, over: boolean) =>
        backupUserState(store, { projectRoot: root, customers: () => [{ id: "acme", offerings: ["acme-course"] }], courseLog, day, logOver: () => over }).then((r) => r[0]!);
      assert.equal((await run("2027-03-01", false)).logs, 20);
      redis.hashes.clear();
      assert.equal((await run("2027-03-02", true)).shrunk, undefined);
      assert.deepEqual((await run("2027-03-03", false)).shrunk, ["course-log"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("a full set of self-test scores is backed up and restored whole, and stays bounded (#331)", async () => {
    const store = new FakeRedis();
    const person = { email: EMAIL, clerkId: "" };
    const save = (to: FakeRedis, n: number) =>
      patchState(person, "selftests", (cur) => withResult(cur, "acme-course", n.toString(16).padStart(10, "0"), { score: 5, total: 5, day: 20_000 + n }, SELFTEST_REDIS_BUDGET_BYTES), { store: to });
    for (let n = 0; n < 500; n++) await save(store, n);
    const full = store.field(EMAIL, "selftests");
    const backup = backupForCustomer("acme", new Set(["acme-course"]), await listPeople(store));
    // One person's part of the file, in its readable layout.
    assert.ok(serializeBackup(backup).length < 60_000);

    const fresh = new FakeRedis();
    await restoreUserState(fresh, parseBackup(serializeBackup(backup)));
    assert.deepEqual(fresh.field(EMAIL, "selftests"), full);

    // Restored next to newer scores, nothing is lost; the next save brings it back under the limit.
    const newer = new FakeRedis();
    for (let n = 1000; n < 1100; n++) await save(newer, n);
    await restoreUserState(newer, backup);
    const count = () => Object.keys((newer.field(EMAIL, "selftests") as Record<string, object>)["acme-course"]!).length;
    assert.equal(count(), Object.keys((full as Record<string, object>)["acme-course"]!).length + 100);
    await save(newer, 1100);
    assert.ok(JSON.stringify(newer.field(EMAIL, "selftests")).length <= SELFTEST_REDIS_BUDGET_BYTES);
  });

  it("a restore never lets already-migrated Clerk metadata come back over the restored state", async () => {
    const store = new FakeRedis();
    const user = clerkUser("user_1", "three@example.com", { progress: { "acme-course": { lesson: 1 } } });
    await readState(user, ["progress"], { store }); // migrated from Clerk
    await patchState(user, "progress", () => ({ "acme-course": { lesson: null } }), { store }); // unmarked in Redis
    let file = "";
    const write: typeof writeDailyCopies = async (_c, _d, copies) => ((file = copies[0]!.body), { result: "created", shrunk: [] });
    await backupUserState(store, { customers: () => [{ id: "acme", offerings: ["acme-course"] }], write });
    const backup = parseBackup(file);
    assert.deepEqual(backup.people[0]!.migratedClerkIds, ["user_1"]);

    const fresh = new FakeRedis();
    await restoreUserState(fresh, backup);
    assert.deepEqual(await readState(user, ["progress"], { store: fresh }), { progress: { "acme-course": {} } });
    assert.throws(() => parseBackup('{"version":1,"customer":"c","people":[{"email":"a@example.com","migratedClerkIds":[1]}]}'), /migratedClerkIds/);
  });
});

describe("putEnrollmentsFile", () => {
  let tmp: string;
  const env = { GITHUB_TOKEN_ENROLLMENTS_ACME: "test-token" };
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "user-state-")));
    fs.mkdirSync(path.join(tmp, "config"));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  function githubSource() {
    fs.writeFileSync(
      path.join(tmp, "config/sources.yaml"),
      "customers:\n  - id: acme\n    sources:\n      - repo: acme/users\n        ref: main\n        enrollments:\n          tokenEnv: GITHUB_TOKEN_ENROLLMENTS_ACME\n"
    );
  }

  function github(opts: { private: boolean; file?: string }) {
    const calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (url === "https://api.github.com/repos/acme/users") return Response.json({ private: opts.private });
      if (method === "GET") {
        if (opts.file === undefined) return new Response("{}", { status: 404 });
        return Response.json({ sha: gitBlobSha(opts.file), encoding: "base64", content: Buffer.from(opts.file).toString("base64") });
      }
      return new Response("{}", { status: opts.file === undefined ? 201 : 200 });
    }) as unknown as typeof fetch;
    return { calls, f };
  }

  it("GitHub: creates, updates with the sha, and makes no commit when unchanged", async () => {
    githubSource();
    const created = github({ private: true });
    assert.equal(await putEnrollmentsFile("acme", BACKUP_PATH, "{}\n", "m", { fetch: created.f, env, projectRoot: tmp }), "created");
    const put = created.calls.find((c) => c.method === "PUT")!;
    assert.equal(put.url, "https://api.github.com/repos/acme/users/contents/user-state/backup.json");
    assert.equal(put.body!.branch, "main");
    assert.equal(put.body!.sha, undefined);

    const same = github({ private: true, file: "{}\n" });
    assert.equal(await putEnrollmentsFile("acme", BACKUP_PATH, "{}\n", "m", { fetch: same.f, env, projectRoot: tmp }), "unchanged");
    assert.ok(!same.calls.some((c) => c.method === "PUT"));

    const changed = github({ private: true, file: "{}\n" });
    assert.equal(await putEnrollmentsFile("acme", BACKUP_PATH, '{"a":1}\n', "m", { fetch: changed.f, env, projectRoot: tmp }), "updated");
    assert.equal(changed.calls.find((c) => c.method === "PUT")!.body!.sha, gitBlobSha("{}\n"));
  });

  it("GitHub: refuses a repository that is not private", async () => {
    githubSource();
    const pub = github({ private: false });
    await assert.rejects(putEnrollmentsFile("acme", BACKUP_PATH, "{}\n", "m", { fetch: pub.f, env, projectRoot: tmp }), /not private/);
    assert.ok(!pub.calls.some((c) => c.method === "PUT"));
  });

  it("folder source: created, unchanged, updated", async () => {
    fs.mkdirSync(path.join(tmp, "users"));
    fs.writeFileSync(path.join(tmp, "config/sources.yaml"), "customers:\n  - id: acme\n    sources:\n      - dir: users\n        enrollments: true\n");
    const body = serializeBackup({ version: 1, customer: "acme", people: [] });
    assert.equal(await putEnrollmentsFile("acme", BACKUP_PATH, body, "m", { projectRoot: tmp }), "created");
    assert.equal(await putEnrollmentsFile("acme", BACKUP_PATH, body, "m", { projectRoot: tmp }), "unchanged");
    assert.equal(await putEnrollmentsFile("acme", BACKUP_PATH, body + " ", "m", { projectRoot: tmp }), "updated");
    assert.equal(fs.readFileSync(path.join(tmp, "users", BACKUP_PATH), "utf8"), body + " ");
    assert.deepEqual(fs.readdirSync(path.join(tmp, "users/user-state")), ["backup.json"]);
  });
});

describe("user state alerts", () => {
  it("a failed copy for a list of everyone isn't reported as a student's failed save", async (t) => {
    const logged: string[] = [];
    t.mock.method(console, "error", (...args: unknown[]) => void logged.push(args.join(" ")));
    resetUserStateAlerts();
    const store = new FakeRedis();
    store.cas = async () => Promise.reject(new Error("redis down"));
    const users = [clerkUser(A, "one@example.com", { selftests: { c1: { abcdef0123: [1, 2, 3] } } })];
    await everyonesState(["selftests"], { store, users: async () => users });
    const alerts = logged.filter((l) => l.startsWith("[alert]"));
    assert.equal(alerts.length, 1);
    assert.match(alerts[0]!, /migration failed/);
    assert.match(alerts[0]!, /No student saw an error/);
    assert.doesNotMatch(alerts[0]!, /A student's save/);
    resetUserStateAlerts();
  });

  it("a payment alert says when Stripe retries and when nothing does", (t) => {
    const logged: string[] = [];
    t.mock.method(console, "error", (...args: unknown[]) => void logged.push(args.join(" ")));
    resetUserStateAlerts();
    alertUserState("payment", new Error("redis down"));
    const alert = logged.find((l) => l.startsWith("[alert]"))!;
    assert.match(alert, /For a refund, or a payment for a course with Zoom registration, Stripe retries the webhook\./);
    assert.match(alert, /Any other payment and a credit enrollment are not retried/);
    resetUserStateAlerts();
  });

  it("a failed note of a cancelled Zoom registration isn't reported as a student's failed save", async (t) => {
    const logged: string[] = [];
    t.mock.method(console, "error", (...args: unknown[]) => void logged.push(args.join(" ")));
    resetUserStateAlerts();
    const store = { hmget: async () => Promise.reject(new Error("redis down")) } as unknown as UserStateRedis;
    await assert.rejects(patchState({ email: EMAIL, clerkId: "" }, "zoomPayments", () => ({}), { store, alert: "zoom mark" }), /redis down/);
    const alert = logged.find((l) => l.startsWith("[alert]"))!;
    assert.match(alert, /No student saw an error/);
    assert.doesNotMatch(alert, /A student's save/);
    resetUserStateAlerts();
  });
});
