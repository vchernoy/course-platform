/**
 * The course log in Redis (lib/course-log.ts), its expiry (lib/course-log-expiry.ts) and its daily
 * copy (lib/course-log-backup.ts). Everything that runs a script runs on the in-memory stand-in and,
 * where redis-server is installed, on a real one.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  courseLogStore,
  KEEP_SECONDS,
  logKey,
  LOGS_SET,
  MAX_ENTRIES,
  parseCourseLog,
  parseLogEntry,
  parseLogKey,
  personId,
  recordArgs,
  upstashCourseLog,
  type CourseLogStore,
  type CourseUse,
} from "../lib/course-log";
import { logCopyWithout, logKeysOf, parseLogCopy, readAllLogs, restoreCourseLogs, serializeLogCopy } from "../lib/course-log-backup";
import { logExpiry, logOverCheck, refreshLogExpiry, UNREADABLE_KEEP_SECONDS, type CourseAccess } from "../lib/course-log-expiry";
import { MAX_REPORT_SECONDS } from "../lib/watch-time";
import { FakeUpstash, hasRedisServer, realUpstash } from "./course-log-redis";

const EMAIL = "student@example.com";
const COURSE = "basics";
const DAY = 86_400;
// The last noon that has passed: expiry is measured on the server's own clock, and use lies in the past.
const NOON = Math.floor((Date.now() / 1000 - DAY / 2) / DAY) * DAY + DAY / 2;
const today = new Date(NOON * 1000).toISOString().slice(0, 10);
const page = (slug: string): CourseUse => ({ kind: "page", page: slug });
const video = (seconds: number, asset = "rec-1"): CourseUse => ({ kind: "video", asset, seconds });

type Backend = { store: CourseLogStore; ttl: (key: string) => Promise<number>; members: () => Promise<string[]> };

function suite(name: string, open: () => Promise<Backend & { close: () => void; clear: () => Promise<void> }>) {
  describe(name, () => {
    let b: Awaited<ReturnType<typeof open>>;
    before(async () => void (b = await open()));
    after(() => b.close());
    beforeEach(() => b.clear());
    const add = (use: CourseUse, at = NOON, email = EMAIL, course = COURSE) => b.store.record(course, email, use, at * 1000);
    const log = async (email = EMAIL, course = COURSE) => parseCourseLog(await b.store.read(logKey(course, personId(email))));

    it("keeps one entry per day and item, with the first and last time and how often", async () => {
      await add(page("intro"), NOON);
      await add(page("intro"), NOON + 600);
      await add(page("etfs"), NOON + 60);
      await add(page("intro"), NOON + DAY);
      await add({ kind: "done", page: "intro" }, NOON + 700);
      await add({ kind: "zoom", page: "intro" }, NOON + 800);
      await add({ kind: "test", page: "intro", id: "0123456789", score: 2, total: 5 }, NOON + 900);
      await add({ kind: "test", page: "intro", id: "0123456789", score: 5, total: 5 }, NOON + 960);
      const l = (await log())!;
      assert.equal(l.email, EMAIL);
      assert.equal(l.offering, COURSE);
      assert.equal(l.last, NOON + DAY);
      const tomorrow = new Date((NOON + DAY) * 1000).toISOString().slice(0, 10);
      assert.deepEqual(l.entries, [
        { day: today, kind: "page", item: "intro", first: NOON, last: NOON + 600, n: 2 },
        { day: today, kind: "page", item: "etfs", first: NOON + 60, last: NOON + 60, n: 1 },
        { day: today, kind: "done", item: "intro", first: NOON + 700, last: NOON + 700, n: 1 },
        { day: today, kind: "zoom", item: "intro", first: NOON + 800, last: NOON + 800, n: 1 },
        { day: today, kind: "test", item: "intro/0123456789", first: NOON + 900, last: NOON + 960, n: 2, score: 5, total: 5 },
        { day: tomorrow, kind: "page", item: "intro", first: NOON + DAY, last: NOON + DAY, n: 1 },
      ]);
    });

    it("loses nothing when many tabs write at once, in any order", async () => {
      await Promise.all(Array.from({ length: 60 }, (_, i) => add(page(`p${i % 3}`), NOON + ((i * 37) % 60))));
      const l = (await log())!;
      assert.deepEqual(l.entries.map((e) => e.n), [20, 20, 20]);
      assert.equal(Math.min(...l.entries.map((e) => e.first)), NOON);
      assert.equal(l.last, NOON + 59);
    });

    it("keeps people and courses apart; the same person by any spelling of their email", async () => {
      await add(page("intro"));
      await add(page("intro"), NOON, " Student@Example.com ");
      await add(page("intro"), NOON, "other@example.com");
      await add(page("intro"), NOON, EMAIL, "advanced");
      assert.equal((await log())!.entries[0]!.n, 2);
      assert.equal((await b.members()).length, 3);
      assert.ok((await b.members()).every((k) => !k.includes("@")), "no email in a key");
      assert.equal(await log("nobody@example.com"), null);
    });

    it("minutes of a recording never run ahead of the clock, over all tabs and recordings", async () => {
      // An honest player: a report every five minutes.
      assert.equal(await add(video(60), NOON), 60);
      for (let i = 1; i <= 6; i++) assert.equal(await add(video(300), NOON + i * 300), 300);
      assert.equal((await log())!.entries[0]!.n, 1860);
      assert.equal((await log())!.entries[0]!.first, NOON - 60, "from when it started playing");
      // The same claim again and again, from several tabs: only the time that passed counts.
      const at = NOON + 1800;
      const got = await Promise.all(Array.from({ length: 20 }, () => add(video(300, "rec-2"), at + 100)));
      const sum = got.reduce((a, x) => a + x, 0);
      assert.ok(sum <= 100 + MAX_REPORT_SECONDS, String(sum));
      const played = (await log())!.entries.filter((e) => e.kind === "video").reduce((a, e) => a + e.n, 0);
      assert.ok(played <= at + 100 - NOON + MAX_REPORT_SECONDS, String(played));
      // Nothing passed: nothing counts, and no entry is made.
      assert.equal(await add(video(300, "rec-3"), at + 100), 0);
      assert.ok(!(await log())!.entries.some((e) => e.item === "rec-3"));
    });

    it("a report just after midnight stays in its own day", async () => {
      const midnight = NOON + DAY / 2;
      await add(video(300), midnight + 60);
      const [e] = (await log())!.entries;
      assert.equal(new Date(e!.first * 1000).toISOString().slice(0, 10), e!.day);
    });

    it("is bounded: the oldest days go first, and it says how many", async () => {
      const key = logKey(COURSE, personId(EMAIL));
      const old = Object.fromEntries(Array.from({ length: MAX_ENTRIES }, (_, i) => {
        const at = NOON - (MAX_ENTRIES - i) * DAY;
        return [`${new Date(at * 1000).toISOString().slice(0, 10)}|page|intro`, `${at},${at},1`];
      }));
      await b.store.restore({ offering: COURSE, email: EMAIL, last: NOON - DAY, expiresAt: NOON + DAY, fields: old });
      for (const slug of ["a", "b", "c"]) await add(page(slug));
      await add(page("a"), NOON + 5); // an entry that is there already drops nothing
      const l = (await log())!;
      assert.equal(l.entries.length, MAX_ENTRIES);
      assert.equal(l.dropped, 3);
      assert.equal(l.entries[0]!.day, new Date((NOON - (MAX_ENTRIES - 3) * DAY) * 1000).toISOString().slice(0, 10));
      assert.deepEqual(l.entries.slice(-3).map((e) => e.item), ["b", "c", "a"].sort());
      assert.ok(JSON.stringify(await b.store.read(key)).length < 90_000);
    });

    it("a write keeps the log for at least a year, and never shortens a longer time", async () => {
      const key = logKey(COURSE, personId(EMAIL));
      await add(page("intro"));
      assert.ok(Math.abs((await b.ttl(key)) - KEEP_SECONDS) < 5);
      const far = Math.floor(Date.now() / 1000) + 2 * KEEP_SECONDS;
      assert.equal(await b.store.setExpiry(key, NOON, far), 1);
      await add(page("intro"), NOON + 1);
      assert.ok((await b.ttl(key)) > KEEP_SECONDS + 1000);
    });

    it("the daily job sets the expiry from the access of that day", async () => {
      const people: Record<string, CourseAccess> = {
        "no-end@example.com": { state: "no-end" },
        "until@example.com": { state: "until", day: new Date((NOON + 100 * DAY) * 1000).toISOString().slice(0, 10) },
        "refunded@example.com": { state: "ended", at: new Date((NOON - 200 * DAY) * 1000).toISOString() },
        "long-gone@example.com": { state: "until", day: new Date((NOON - 400 * DAY) * 1000).toISOString().slice(0, 10) },
        "vanished@example.com": { state: "unknown" },
      };
      const lastOf: Record<string, number> = { "refunded@example.com": NOON - 210 * DAY, "long-gone@example.com": NOON - 500 * DAY };
      for (const email of Object.keys(people)) await add(page("intro"), lastOf[email] ?? NOON, email);
      // As earlier runs left the two whose access ended a while ago: noted the day after.
      const noted = (email: string, endedAt: number) => b.store.setExpiry(logKey(COURSE, personId(email)), lastOf[email]!, NOON + 5 * DAY, endedAt);
      await noted("refunded@example.com", NOON - 200 * DAY);
      await noted("long-gone@example.com", NOON - 399.5 * DAY);
      const run = () => refreshLogExpiry(b.store, { customerOf: () => "acme", lookup: () => (email) => people[email]! });
      assert.deepEqual(await run(), { logs: 5, changed: 3, deleted: 1, unreadable: [] });
      // Days from the start of today to the expiry, to a hundredth.
      const days = async (email: string) => Math.round(((Date.now() / 1000 + (await b.ttl(logKey(COURSE, personId(email)))) - NOON) / DAY + 0.5) * 100) / 100;
      const aYear = (d: number) => assert.ok(d >= 365 && d <= 366.51, String(d));
      aYear(await days("no-end@example.com"));
      assert.equal(await days("until@example.com"), 466);
      assert.equal(await days("refunded@example.com"), 165.5);
      aYear(await days("vanished@example.com"));
      assert.equal(await log("long-gone@example.com"), null);
      assert.equal((await b.members()).length, 4);
      // Nothing changed: nothing is written. Extended, then closed: it follows.
      assert.deepEqual(await run(), { logs: 4, changed: 0, deleted: 0, unreadable: [] });
      people["until@example.com"] = { state: "until", day: new Date((NOON + 300 * DAY) * 1000).toISOString().slice(0, 10) };
      await run();
      assert.equal(await days("until@example.com"), 666);
      people["until@example.com"] = { state: "ended", at: new Date((NOON + DAY) * 1000).toISOString() };
      await run();
      assert.equal(await days("until@example.com"), 366.5);
      // Not found any more: a year from now. The year of someone whose access was over already goes on.
      people["until@example.com"] = { state: "until", day: new Date((NOON + 900 * DAY) * 1000).toISOString().slice(0, 10) };
      await run();
      people["until@example.com"] = { state: "unknown" };
      people["refunded@example.com"] = { state: "unknown" };
      assert.equal((await run()).changed, 1);
      assert.ok(Math.abs((await b.ttl(logKey(COURSE, personId("until@example.com")))) - KEEP_SECONDS) < 5);
      assert.equal(await days("refunded@example.com"), 165.5);
      assert.equal((await run()).changed, 0);
      // A course the site no longer has is the same (also for the one without an end date).
      await b.store.setExpiry(logKey(COURSE, personId("until@example.com")), NOON, NOON + 900 * DAY);
      assert.equal((await refreshLogExpiry(b.store, { customerOf: () => null })).changed, 2);
      assert.ok(Math.abs((await b.ttl(logKey(COURSE, personId("until@example.com")))) - KEEP_SECONDS) < 5);
    });

    it("never deletes a log whose access data can't be read", async (t) => {
      t.mock.method(console, "error", () => undefined);
      const key = logKey(COURSE, personId(EMAIL));
      await add(page("intro"), NOON - 380 * DAY);
      await b.store.setExpiry(key, NOON - 380 * DAY, Math.floor(Date.now() / 1000) + 60);
      const broken = () =>
        refreshLogExpiry(b.store, {
          customerOf: () => "acme",
          lookup: () => {
            throw new Error("students.yaml: broken");
          },
        });
      assert.deepEqual(await broken(), { logs: 1, changed: 1, deleted: 0, unreadable: ["acme"] });
      assert.ok(Math.abs((await b.ttl(key)) - UNREADABLE_KEEP_SECONDS) < 60);
      // Nor is a time years ahead lowered then.
      await b.store.setExpiry(key, NOON - 380 * DAY, NOON + 900 * DAY);
      assert.equal((await broken()).changed, 0);
      // A course the site no longer has, gone since a while: the time that is set stands.
      await b.store.setExpiry(key, NOON - 380 * DAY, NOON + 30 * DAY, NOON - 335 * DAY);
      assert.deepEqual(await refreshLogExpiry(b.store, { customerOf: () => null }), { logs: 1, changed: 0, deleted: 0, unreadable: [] });
    });

    it("someone active while the job runs keeps their log", async () => {
      const key = logKey(COURSE, personId(EMAIL));
      await add(page("intro"), NOON - 500 * DAY);
      await add(page("intro"), NOON);
      assert.equal(await b.store.setExpiry(key, NOON - 500 * DAY, 1), 0);
      assert.ok(await log());
    });

    it("a log that is gone leaves the list, one started since stays", async () => {
      await add(page("intro"));
      await add(page("intro"), NOON, "other@example.com");
      const key = logKey(COURSE, personId(EMAIL));
      await b.store.setExpiry(key, NOON, 1);
      assert.equal((await b.members()).length, 1);
      assert.equal((await b.store.metas([key, ...(await b.store.keys())], Date.now())).length, 1);
    });

    it("a restore keeps the limit too: an older copy brings nothing back into a full log", async () => {
      const day = (i: number) => {
        const at = NOON - (MAX_ENTRIES - i) * DAY;
        return [`${new Date(at * 1000).toISOString().slice(0, 10)}|page|intro`, `${at},${at},1`] as const;
      };
      const copy = Object.fromEntries(Array.from({ length: MAX_ENTRIES }, (_, i) => day(i)));
      const restore = (fields: Record<string, string>) => b.store.restore({ offering: COURSE, email: EMAIL, last: NOON - DAY, expiresAt: NOON + DAY, fields });
      assert.equal(await restore(copy), MAX_ENTRIES);
      await add(page("new"));
      const before = (await log())!;
      assert.equal(before.dropped, 1);
      assert.equal(await restore(copy), 0);
      assert.deepEqual(await log(), before, "the entry that went stays gone and is counted once");

      // Into a log started anew after a loss: the newest of both stay, and it says what didn't fit.
      await b.clear();
      await add(page("new"));
      await add(page("newer"), NOON + 5);
      assert.equal(await restore(copy), MAX_ENTRIES - 2);
      let l = (await log())!;
      assert.deepEqual([l.entries.length, l.dropped, l.entries[0]!.day], [MAX_ENTRIES, 2, day(2)[0].slice(0, 10)]);
      assert.deepEqual(l.entries.slice(-2).map((e) => e.item), ["new", "newer"]);

      // Everything lost, then restored from a copy of a log that had dropped some: it still says so.
      const lost = (await readAllLogs(b.store))[0]!;
      assert.equal(lost.dropped, 2);
      await b.clear();
      await restoreCourseLogs(b.store, parseLogCopy(serializeLogCopy("acme", new Set([COURSE]), [lost])));
      assert.equal((await log())!.dropped, 2);
      // Also when an entry had been made before the restore, which pushes one more out; and only once.
      await b.clear();
      await add(page("newest"), NOON + 9);
      for (let i = 0; i < 2; i++) await restoreCourseLogs(b.store, { version: 1, kind: "course-log", customer: "acme", logs: [lost] });
      assert.equal((await log())!.dropped, 3);

      // An older copy and then a newer one: what the newer one counted isn't counted again (#408).
      await b.clear();
      const full = (from: number) => Object.fromEntries(Array.from({ length: MAX_ENTRIES }, (_, i) => day(i + from)));
      const restoreCopy = (fields: Record<string, string>, dropped: number) => b.store.restore({ offering: COURSE, email: EMAIL, last: NOON - DAY, expiresAt: NOON + DAY, dropped, fields });
      await restoreCopy(full(0), 2);
      await restoreCopy(full(3), 5);
      assert.equal((await log())!.dropped, 5);

      // A copy newer than what is there: the older live entries go, and are counted.
      await b.clear();
      await restore(Object.fromEntries([day(0), day(1), day(2)]));
      assert.equal(await restore(Object.fromEntries(Array.from({ length: MAX_ENTRIES - 1 }, (_, i) => day(i + 3)))), MAX_ENTRIES - 1);
      l = (await log())!;
      assert.deepEqual([l.entries.length, l.dropped, l.entries[0]!.day], [MAX_ENTRIES, 2, day(2)[0].slice(0, 10)]);
    });

    it("copies each customer's logs, and restores only what is missing", async () => {
      await add(page("intro"), NOON);
      await add({ kind: "test", page: "intro", id: "0123456789", score: 4, total: 5 }, NOON + 5);
      await add(page("intro"), NOON, "other@example.com", "theirs");
      const logs = await readAllLogs(b.store);
      const text = serializeLogCopy("acme", new Set([COURSE]), logs);
      assert.ok(!text.includes("other@example.com"));
      const copy = parseLogCopy(text);
      assert.equal(copy.logs.length, 1);
      assert.equal(parseLogCopy(serializeLogCopy("none", new Set(), logs)).logs.length, 0);

      // Into an emptied Redis where they have been active again: that entry stays as it is.
      await b.clear();
      await add(page("intro"), NOON + 100);
      await add(page("etfs"), NOON + 200);
      assert.deepEqual(await restoreCourseLogs(b.store, copy, { dryRun: true }), { logs: 1, expired: 0, added: 2 });
      assert.equal((await log())!.entries.length, 2);
      assert.deepEqual(await restoreCourseLogs(b.store, copy), { logs: 1, expired: 0, added: 1 });
      const l = (await log())!;
      assert.deepEqual(l.entries.map((e) => [e.kind, e.item, e.first]), [["test", "intro/0123456789", NOON + 5], ["page", "intro", NOON + 100], ["page", "etfs", NOON + 200]]);
      assert.equal(l.last, NOON + 200);
      assert.deepEqual(await restoreCourseLogs(b.store, copy), { logs: 1, expired: 0, added: 0 });

      // Everything gone: the log comes back with the expiry it had. One whose year is over doesn't.
      await b.clear();
      const far = { ...copy, logs: [{ ...copy.logs[0]!, expiresAt: NOON + 600 * DAY }, { ...copy.logs[0]!, email: "gone@example.com", expiresAt: NOON - 2 * DAY }] };
      assert.deepEqual(await restoreCourseLogs(b.store, far), { logs: 1, expired: 1, added: 2 });
      assert.ok(Math.abs(Date.now() / 1000 + (await b.ttl(logKey(COURSE, personId(EMAIL)))) - (NOON + 600 * DAY)) < 5);
      assert.equal(await log("gone@example.com"), null);
      assert.equal((await b.members()).length, 1);

      // Since when there is no access comes back with the log, unless there is one already.
      const since = async () => (await b.store.metas([logKey(COURSE, personId(EMAIL))], Date.now()))[0]!.endedAt;
      const over = { ...copy, logs: [{ ...copy.logs[0]!, endedAt: NOON - 9 * DAY }] };
      await restoreCourseLogs(b.store, over);
      assert.equal(await since(), null);
      await b.clear();
      await restoreCourseLogs(b.store, over);
      assert.equal(await since(), NOON - 9 * DAY);
      assert.equal((await readAllLogs(b.store))[0]!.endedAt, NOON - 9 * DAY);
      // Used again: there is access.
      await add(page("intro"), NOON + 300);
      assert.equal(await since(), null);
    });

    it("deletes one person's logs, of all courses or one", async () => {
      for (const course of [COURSE, "advanced", "third"]) await add(page("intro"), NOON, EMAIL, course);
      await add(page("intro"), NOON, "other@example.com");
      assert.deepEqual(await logKeysOf(b.store, personId(EMAIL), "advanced"), [logKey("advanced", personId(EMAIL))]);
      assert.equal(await b.store.remove(await logKeysOf(b.store, personId(EMAIL), "advanced")), 1);
      assert.equal(await b.store.remove(await logKeysOf(b.store, personId(EMAIL.toUpperCase()))), 2);
      assert.equal(await b.store.remove([]), 0);
      assert.deepEqual(await b.members(), [logKey(COURSE, personId("other@example.com"))]);
      assert.equal(await log(), null);
    });
  });
}

suite("in memory", async () => {
  const fake = new FakeUpstash();
  return {
    store: upstashCourseLog(fake.client),
    ttl: async (key) => Math.round((fake.expires.get(key) ?? 0) - Date.now() / 1000),
    members: async () => [...(fake.sets.get(LOGS_SET) ?? [])],
    clear: async () => {
      fake.hashes.clear();
      fake.sets.clear();
      fake.expires.clear();
    },
    close: () => undefined,
  };
});

if (hasRedisServer) {
  suite("on a real Redis", async () => {
    const r = await realUpstash();
    return {
      store: upstashCourseLog(r.client),
      ttl: async (key) => Number(await r.run("ttl", key)),
      members: async () => (await r.run("smembers", LOGS_SET)) as string[],
      clear: async () => void (await r.run("flushall")),
      close: r.close,
    };
  });
} else {
  it("on a real Redis", { skip: "redis-server isn't installed" }, () => undefined);
}

describe("course log, without a server", () => {
  it("one use is one command", async () => {
    const fake = new FakeUpstash();
    await upstashCourseLog(fake.client).record(COURSE, EMAIL, page("intro"), NOON * 1000);
    assert.deepEqual(fake.commands, ["eval"]);
  });

  it("takes only slugs and whole numbers in range", () => {
    const bad: unknown[] = [
      page("../x"),
      page("a|b"),
      video(0),
      video(1.5),
      video(MAX_REPORT_SECONDS + 1),
      { kind: "video", asset: "Rec", seconds: 5 },
      { kind: "test", page: "intro", id: "nope", score: 1, total: 2 },
      { kind: "test", page: "intro", id: "0123456789", score: 1, total: 99 },
    ];
    for (const use of bad) assert.throws(() => recordArgs(COURSE, EMAIL, use as CourseUse, NOON * 1000), /bad course log/, JSON.stringify(use));
    assert.throws(() => logKey("a:b", personId(EMAIL)), /bad course log key/);
    assert.throws(() => logKey(COURSE, EMAIL), /bad course log key/);
    assert.deepEqual(parseLogKey(logKey(COURSE, personId(EMAIL))), { offering: COURSE, person: personId(EMAIL) });
    assert.equal(parseLogKey("ap:user:x"), null);
  });

  it("reads only entries it knows", () => {
    assert.equal(parseLogEntry("email", EMAIL), null);
    assert.equal(parseLogEntry("2027-01-01|click|intro", "1,2,3"), null);
    assert.equal(parseLogEntry("2027-01-01|page|intro", "1,2"), null);
    assert.equal(parseLogEntry("2027-01-01|page|intro", "1,2,3,4,5"), null);
    assert.equal(parseLogEntry("2027-01-01|test|intro/0123456789", "1,2,3"), null);
    assert.equal(parseCourseLog({}), null);
  });

  it("the expiry of each kind of access", () => {
    const at = Date.parse("2027-06-01T10:00:00Z") / 1000;
    const now = at + DAY;
    const expiry = (access: CourseAccess, endedAt: number | null = null) => logExpiry(access, { last: at, expiresAt: null, endedAt }, now).expiresAt;
    const iso = (s: number) => new Date(s * 1000).toISOString();
    assert.equal(iso(expiry({ state: "no-end" })), "2028-05-31T10:00:00.000Z");
    assert.equal(iso(expiry({ state: "until", day: "2027-12-31" })), "2028-12-31T00:00:00.000Z");
    assert.equal(iso(expiry({ state: "ended", at: "2027-07-01T00:00:00Z" })), "2028-06-30T00:00:00.000Z");
    assert.equal(iso(expiry({ state: "until", day: "2027-01-01" }, Date.parse("2027-01-02") / 1000)), "2028-05-31T10:00:00.000Z", "never before a year after the last entry");
    assert.equal(expiry({ state: "unknown" }), now + KEEP_SECONDS);
    assert.equal(expiry({ state: "unknown" }, now - DAY / 2), now - DAY / 2 + KEEP_SECONDS, "never extended");
    assert.equal(expiry({ state: "ended", at: "2027-06-01T12:00:00Z" }), at + DAY / 12 + KEEP_SECONDS, "a recent end is exact");
    assert.deepEqual(logExpiry({ state: "no-end" }, { last: at, expiresAt: null, endedAt: at }, now).endedAt, null, "access again: no longer noted");
  });

  it("for someone no longer found the year starts once, though the job runs every day", async (t) => {
    const fake = new FakeUpstash();
    let now = NOON;
    fake.now = () => now;
    const store = upstashCourseLog(fake.client);
    const key = logKey(COURSE, personId(EMAIL));
    await store.record(COURSE, EMAIL, page("intro"), now * 1000);
    await store.setExpiry(key, NOON, NOON + 5 * KEEP_SECONDS);
    let access: CourseAccess = { state: "unknown" };
    const run = () => refreshLogExpiry(store, { nowMs: now * 1000, customerOf: () => "acme", lookup: () => () => access });
    let deletedAfter = 0;
    for (let d = 1; d < 400 && !deletedAfter; d++) {
      now = NOON + d * DAY;
      await run();
      if (!(await store.read(key)).email) deletedAfter = d;
    }
    assert.equal(deletedAfter, 366, "a year from the first run, on day 1");
    // Found again meanwhile: that access counts.
    await store.record(COURSE, EMAIL, page("intro"), now * 1000);
    await store.setExpiry(key, now, now + 5 * KEEP_SECONDS);
    await run();
    access = { state: "until", day: new Date((now + 700 * DAY) * 1000).toISOString().slice(0, 10) };
    await run();
    assert.ok(fake.expires.get(key)! > now + KEEP_SECONDS + 699 * DAY);
    // Not while the access data can't be read.
    t.mock.method(console, "error", () => undefined);
    const before = fake.expires.get(key);
    const broken = () => {
      throw new Error("broken");
    };
    assert.equal((await refreshLogExpiry(store, { nowMs: now * 1000, customerOf: () => "acme", lookup: broken })).changed, 0);
    assert.equal(fake.expires.get(key), before);
  });

  // Each row: how access was until day 100, what is found from then on, and the last use (day).
  const vanishing: [string, CourseAccess, (day: (n: number) => string) => CourseAccess, number][] = [
    ["dated access after an old refund", { state: "until", day: "2099-12-31" }, (day) => ({ state: "ended", at: day(-630) }), -300],
    ["dated access after a refund within the last year", { state: "until", day: "2099-12-31" }, (day) => ({ state: "ended", at: day(-200) }), 0],
    ["a second purchase refunded, the first one over long ago", { state: "until", day: "2099-12-31" }, (day) => ({ state: "until", day: day(-500).slice(0, 10) }), -300],
    ["access without an end date, nothing on record", { state: "no-end" }, () => ({ state: "unknown" }), -200],
    ["access without an end date, an old refund on record", { state: "no-end" }, (day) => ({ state: "ended", at: day(-630) }), -200],
    ["access without an end date, refunded", { state: "no-end" }, (day) => ({ state: "ended", at: day(99.8) }), -200],
  ];
  for (const [what, before, found, lastUse] of vanishing) {
    it(`a year after the access that ended last: ${what}`, async () => {
      const fake = new FakeUpstash();
      let now = NOON + lastUse * DAY;
      fake.now = () => now;
      const store = upstashCourseLog(fake.client);
      const key = logKey(COURSE, personId(EMAIL));
      await store.record(COURSE, EMAIL, page("intro"), now * 1000);
      const after = found((n) => new Date((NOON + n * DAY) * 1000).toISOString());
      let deletedOn = 0;
      for (let d = lastUse + 1; d < 900 && !deletedOn; d++) {
        now = NOON + d * DAY;
        await refreshLogExpiry(store, { nowMs: now * 1000, customerOf: () => "acme", lookup: () => () => (d < 100 ? before : after) });
        if (!(await store.read(key)).email) deletedOn = d;
      }
      assert.equal(deletedOn, 465);
    });
  }

  // Each row: how long before the dispute they last used the course (days), and the day the log is deleted,
  // counted from the day the dispute opened. Access has no end date, and comes back on day 40.
  for (const [what, unused, used, deleted] of [
    ["not used since", 330, null, 366],
    ["used after it came back", 330, 50, 415],
  ] as [string, number, number | null, number][]) {
    it(`a dispute won doesn't bring the deletion forward: ${what}`, async () => {
      const fake = new FakeUpstash();
      let now = NOON - unused * DAY;
      fake.now = () => now;
      const store = upstashCourseLog(fake.client);
      const key = logKey(COURSE, personId(EMAIL));
      await store.record(COURSE, EMAIL, page("intro"), now * 1000);
      let deletedOn = 0;
      for (let d = 1 - unused; d < 900 && !deletedOn; d++) {
        now = NOON + d * DAY;
        if (d === used) await store.record(COURSE, EMAIL, page("intro"), now * 1000);
        const access: CourseAccess = d >= 1 && d < 40 ? { state: "unknown" } : { state: "no-end" };
        await refreshLogExpiry(store, { nowMs: now * 1000, customerOf: () => "acme", lookup: () => () => access });
        if (!(await store.read(key)).email) deletedOn = d;
      }
      assert.equal(deletedOn, deleted);
    });
  }

  // Each row: the access found before it couldn't be read, and after it can again (#408).
  for (const [what, access] of [
    ["no end date", { state: "no-end" }],
    ["over, nothing on record", { state: "unknown" }],
  ] as [string, CourseAccess][]) {
    it(`access that can't be read keeps a log, and the time it adds is taken back: ${what}`, async (t) => {
    const owed = NOON - 350 * DAY + KEEP_SECONDS;
    const fake = new FakeUpstash();
    let now = NOON - 350 * DAY;
    fake.now = () => now;
    const store = upstashCourseLog(fake.client);
    const key = logKey(COURSE, personId(EMAIL));
    await store.record(COURSE, EMAIL, page("intro"), now * 1000);
    const run = (lookup: () => () => CourseAccess) => refreshLogExpiry(store, { nowMs: now * 1000, customerOf: () => "acme", lookup });
    await run(() => () => access);
    t.mock.method(console, "error", () => {});
    now = NOON;
    for (let d = 0; d < 3; d++, now += DAY) {
      await run(() => {
        throw new Error("unreadable");
      });
    }
    assert.ok(fake.expires.get(key)! > owed);
    await run(() => () => access);
    assert.equal(fake.expires.get(key), owed);
    assert.equal(fake.hashes.get(key)!.has("held"), false);
  });
  }

  it("an end date years ahead that is taken away doesn't keep an unused log for years", async () => {
    const fake = new FakeUpstash();
    fake.now = () => NOON;
    const store = upstashCourseLog(fake.client);
    await store.record(COURSE, EMAIL, page("intro"), (NOON - 100 * DAY) * 1000);
    const run = (access: CourseAccess) => refreshLogExpiry(store, { nowMs: NOON * 1000, customerOf: () => "acme", lookup: () => () => access });
    await run({ state: "until", day: "2099-12-31" });
    await run({ state: "no-end" });
    assert.equal(fake.expires.get(logKey(COURSE, personId(EMAIL))), NOON - 100 * DAY + KEEP_SECONDS);
  });

  it("access that ended long ago stays ended: a course gone later, a refund later, a restored log don't start the year anew", async () => {
    const fake = new FakeUpstash();
    let now = NOON;
    fake.now = () => now;
    const store = upstashCourseLog(fake.client);
    const key = logKey(COURSE, personId(EMAIL));
    await store.record(COURSE, EMAIL, page("intro"), now * 1000);
    const run = (access: CourseAccess, course: string | null = "acme") => refreshLogExpiry(store, { nowMs: now * 1000, customerOf: () => course, lookup: () => () => access });
    now += DAY;
    // Used on the last day.
    await run({ state: "until", day: today });
    const set = NOON + DAY / 2 + KEEP_SECONDS;
    assert.equal(fake.expires.get(key), set);
    now = NOON + 200 * DAY;
    await run({ state: "unknown" }, null);
    await run({ state: "ended", at: new Date((now - 60) * 1000).toISOString() });
    assert.equal(fake.expires.get(key), set);
    const copy = parseLogCopy(serializeLogCopy("acme", new Set([COURSE]), await readAllLogs(store, now * 1000)));
    fake.hashes.clear();
    fake.expires.clear();
    await restoreCourseLogs(store, copy, { nowMs: now * 1000 });
    await run({ state: "unknown" });
    assert.equal(fake.expires.get(key), set);
    // Used again, so there was access again: a year from when that is over.
    await store.record(COURSE, EMAIL, page("intro"), now * 1000);
    now += 10 * DAY;
    await run({ state: "unknown" });
    assert.equal(fake.expires.get(key), now + KEEP_SECONDS);
  });

  it("knows which logs of an older copy are over by now", () => {
    const now = NOON;
    const over = logOverCheck({
      nowMs: now * 1000,
      customerOf: () => "acme",
      lookup: () => (email) => (email === "ended@example.com" ? { state: "until", day: new Date((now - 400 * DAY) * 1000).toISOString().slice(0, 10) } : { state: "no-end" }),
    });
    const l = { email: EMAIL, offering: COURSE, last: now - 390 * DAY, expiresAt: now + DAY, endedAt: null };
    assert.equal(over({ ...l, last: now - 5 * DAY }), false);
    assert.equal(over({ ...l, last: now - 5 * DAY, expiresAt: now }), true, "its own time has passed");
    assert.equal(over({ ...l, email: "ended@example.com", endedAt: now - 399 * DAY }), true, "today's access puts it in the past");
    const text = serializeLogCopy("acme", new Set([COURSE]), ["ended@example.com", EMAIL].map((email) => ({ email, course: COURSE, last: l.last, expiresAt: email === EMAIL ? now - 1 : l.expiresAt, endedAt: now - 399 * DAY, entries: { "2027-01-01|page|intro": "1,2,3" } })));
    assert.equal(parseLogCopy(logCopyWithout(text, () => false)).logs.length, 2);
    assert.equal(parseLogCopy(logCopyWithout(text, over)).logs.length, 0);
  });

  it("keeps a restored longer expiry across an unreadable-access hold (#425)", async () => {
    const fake = new FakeUpstash();
    const store = upstashCourseLog(fake.client);
    const key = logKey(COURSE, personId(EMAIL));
    let now = NOON;
    fake.now = () => now;
    const run = (access: Parameters<typeof logExpiry>[0] | null) =>
      refreshLogExpiry(store, {
        nowMs: now * 1000,
        customerOf: () => "acme",
        lookup: () => {
          if (access === null) throw new Error("unreadable");
          return () => access;
        },
      });

    // Ended recently -> original expiry is ~10 days from when the unreadable run happens.
    await store.record(COURSE, EMAIL, page("intro"), now * 1000);
    await run({ state: "ended", at: new Date((now - 60) * 1000).toISOString() });
    const shortExpiry = now + KEEP_SECONDS;
    assert.equal(fake.expires.get(key), shortExpiry);

    // Move to 10 days before shortExpiry; unreadable run saves held=shortExpiry and extends TTL by 30d.
    now = shortExpiry - 10 * DAY;
    await run(null);
    assert.equal(fake.hashes.get(key)?.get("held"), String(shortExpiry));
    assert.equal(fake.expires.get(key), now + UNREADABLE_KEEP_SECONDS);

    const makeCopy = (expiresAt: number) =>
      parseLogCopy(
        serializeLogCopy("acme", new Set([COURSE]), [
          { email: EMAIL, course: COURSE, last: NOON, expiresAt, endedAt: NOON - 60, entries: { "2027-01-01|page|intro": "1,2,3" } },
        ]),
      );

    // Shorter restore leaves held untouched.
    await restoreCourseLogs(store, makeCopy(shortExpiry - 2 * DAY), { nowMs: now * 1000 });
    assert.equal(fake.hashes.get(key)?.get("held"), String(shortExpiry));

    // Restore between held and temporary hold TTL raises held so the next readable run keeps it.
    const midExpiry = shortExpiry + 10 * DAY;
    await restoreCourseLogs(store, makeCopy(midExpiry), { nowMs: now * 1000 });
    assert.equal(fake.hashes.get(key)?.get("held"), String(midExpiry));
    assert.equal(fake.expires.get(key), now + UNREADABLE_KEEP_SECONDS);

    // Next readable run restores midExpiry instead of reverting to shortExpiry.
    await run({ state: "no-end" });
    assert.equal(fake.hashes.get(key)?.get("held"), undefined);
    assert.equal(fake.expires.get(key), midExpiry);

    // Restore beyond temporary hold TTL clears held immediately and extends TTL.
    await run(null);
    assert.equal(fake.hashes.get(key)?.get("held"), String(midExpiry));
    const longExpiry = now + 200 * DAY;
    await restoreCourseLogs(store, makeCopy(longExpiry), { nowMs: now * 1000 });
    assert.equal(fake.hashes.get(key)?.get("held"), undefined);
    assert.equal(fake.expires.get(key), longExpiry);

    // Next readable run keeps longExpiry.
    await run({ state: "no-end" });
    assert.equal(fake.expires.get(key), longExpiry);
  });

  it("refuses a copy with anything unexpected in it", () => {
    const l = { email: EMAIL, course: COURSE, last: 5, expiresAt: 6, entries: { "2027-01-01|page|intro": "1,2,3" } };
    const copy = (over: object, log: object = {}) => JSON.stringify({ version: 1, kind: "course-log", customer: "acme", logs: [{ ...l, ...log }], ...over });
    assert.equal(parseLogCopy(copy({})).logs.length, 1);
    assert.throws(() => parseLogCopy(copy({ kind: "user-state" })), /not a course log copy/);
    assert.throws(() => parseLogCopy(copy({ version: 2 })), /not a course log copy/);
    assert.throws(() => parseLogCopy(copy({}, { course: "../x" })), /without a person or a course/);
    assert.throws(() => parseLogCopy(copy({}, { expiresAt: "soon" })), /without its times/);
    assert.throws(() => parseLogCopy(copy({}, { endedAt: "soon" })), /without its times/);
    assert.throws(() => parseLogCopy(copy({}, { entries: { email: "x" } })), /unexpected entry/);
  });

  it("no Redis: no log", () => {
    assert.equal(courseLogStore({}), null);
    assert.equal(courseLogStore({ KV_REST_API_URL: "https://x.upstash.io", KV_REST_API_TOKEN: "t", VERCEL_ENV: "preview" }), null, "nor in a preview deployment");
  });
});
