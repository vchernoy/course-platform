import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  countingTouch,
  isBot,
  landingOffering,
  mergeProfileEntry,
  parseRefCookie,
  profileReferrals,
  serializeRefCookie,
  sourceHost,
  withClick,
} from "../lib/referral-attribution";
import {
  buyerEligible,
  maySharePolicy,
  mergeReferralSettings,
  rulesFor,
  validateReferralSettings,
  DEFAULT_REFERRAL_SETTINGS,
} from "../lib/referral-settings";
import { readStats, recordClick, recordSignup, referrersWithClicks, topSources, type StatsStore } from "../lib/referral-stats";

const A = "user_AAAAAAAAAAAA";
const B = "user_BBBBBBBBBBBB";
const codeA = `${A}.aaaaaaaaaaaaaaaa`;
const codeB = `${B}.bbbbbbbbbbbbbbbb`;
const DAY = 86_400;

describe("referral clicks in the cookie", () => {
  it("keeps the first and the last click per course", () => {
    let c = withClick([], "spring", codeA, 1000);
    c = withClick(c, "spring", codeB, 2000);
    assert.deepEqual(c, [{ offering: "spring", first: { code: codeA, at: 1000 }, last: { code: codeB, at: 2000 } }]);
    assert.deepEqual(parseRefCookie(serializeRefCookie(c)), c);
  });

  it("keeps the most recent four courses and drops anything malformed", () => {
    let c = withClick([], "a", codeA, 1);
    for (const s of ["b", "c", "d", "e"]) c = withClick(c, s, codeA, 2);
    assert.deepEqual(c.map((e) => e.offering), ["e", "d", "c", "b"]);
    assert.deepEqual(withClick(c, "../x", codeA, 3), c);
    assert.deepEqual(withClick(c, "f", "user_x.short", 3), c);
    assert.deepEqual(parseRefCookie("spring~bad~1~bad~2!fall~" + codeA + "~5~" + codeA + "~6"), [
      { offering: "fall", first: { code: codeA, at: 5 }, last: { code: codeA, at: 6 } },
    ]);
    assert.deepEqual(parseRefCookie(codeA), [], "the old single-code cookie is ignored");
    assert.deepEqual(parseRefCookie(undefined), []);
  });

  it("only the landing page of a course takes a click", () => {
    assert.equal(landingOffering("/p/spring"), "spring");
    assert.equal(landingOffering("/p/spring/"), "spring");
    assert.equal(landingOffering("/p/spring/checkout"), null);
    assert.equal(landingOffering("/offerings/spring"), null);
  });
});

describe("referral clicks in the profile", () => {
  it("reads only valid entries, prototype-safe", () => {
    const meta = { referrals: { spring: { first: { referrer: A, at: 10 }, last: { referrer: B, at: 20 } }, __proto__: { x: 1 }, bad: { first: {} } } };
    const r = profileReferrals(meta);
    assert.deepEqual(Object.keys(r), ["spring"]);
    assert.equal(Object.getPrototypeOf(r), null);
    assert.equal(Object.keys(profileReferrals(null)).length, 0);
  });

  it("merging keeps the earliest first and the latest last click", () => {
    const prev = { first: { referrer: A, at: 10 }, last: { referrer: A, at: 10 } };
    assert.deepEqual(mergeProfileEntry(prev, { first: { referrer: B, at: 30 }, last: { referrer: B, at: 30 } }), {
      first: { referrer: A, at: 10 },
      last: { referrer: B, at: 30 },
    });
    assert.deepEqual(mergeProfileEntry(undefined, prev), prev);
  });

  it("the counting click: first or last, inside the window", () => {
    const now = 100 * DAY * 1000;
    const entry = { first: { referrer: A, at: 50 * DAY }, last: { referrer: B, at: 90 * DAY } };
    assert.equal(countingTouch(entry, "first", 60, now)?.referrer, A);
    assert.equal(countingTouch(entry, "last", 60, now)?.referrer, B);
    // The first click is too old: the last one still counts.
    assert.equal(countingTouch(entry, "first", 30, now)?.referrer, B);
    assert.equal(countingTouch(entry, "first", 5, now), null);
    assert.equal(countingTouch(undefined, "first", 60, now), null);
  });

  it("bots and link previews aren't clicks; sources are host names", () => {
    assert.equal(isBot("Mozilla/5.0 (Macintosh) Safari/605"), false);
    assert.equal(isBot("TelegramBot (like TwitterBot)"), true);
    assert.equal(isBot("facebookexternalhit/1.1"), true);
    assert.equal(isBot(null), true);
    assert.equal(sourceHost("https://www.reddit.com/r/x?y=1", "activepress.app"), "reddit.com");
    assert.equal(sourceHost("https://activepress.app/p/x", "activepress.app"), "direct");
    assert.equal(sourceHost(null, "activepress.app"), "direct");
    assert.equal(sourceHost("not a url", "activepress.app"), "other");
  });
});

describe("referral settings (config/referrals.yaml)", () => {
  it("defaults: first click, 60 days, enrolled students share, new customers", () => {
    assert.deepEqual(validateReferralSettings(undefined), DEFAULT_REFERRAL_SETTINGS);
    assert.deepEqual(rulesFor(DEFAULT_REFERRAL_SETTINGS, "x"), { attribution: "first", windowDays: 60, share: "enrolled", eligible: "newCustomers" });
  });

  it("per-course overrides and lists", () => {
    const s = validateReferralSettings({
      attribution: "last",
      share: "enrolledAny",
      promoters: ["Promo@Mail.net"],
      disabled: ["spam@mail.net"],
      offerings: { spring: { windowDays: 30, eligible: "newAccounts" } },
    });
    assert.deepEqual(rulesFor(s, "spring"), { attribution: "last", windowDays: 30, share: "enrolledAny", eligible: "newAccounts" });
    assert.deepEqual(rulesFor(s, "fall").windowDays, 60);
    assert.deepEqual(s.promoters, ["promo@mail.net"]);
    assert.equal(rulesFor(s, "constructor").windowDays, 60, "prototype keys aren't courses");
  });

  it("rejects mistakes", () => {
    assert.throws(() => validateReferralSettings({ attribution: "middle" }), /attribution/);
    assert.throws(() => validateReferralSettings({ windowDays: 0 }), /windowDays/);
    assert.throws(() => validateReferralSettings({ windowDays: 400 }), /windowDays/);
    assert.throws(() => validateReferralSettings({ share: "everyone" }), /share/);
    assert.throws(() => validateReferralSettings({ shar: "anyone" }), /not a known setting/);
    assert.throws(() => validateReferralSettings({ promoters: ["not-an-email"] }), /promoters/);
    assert.throws(() => validateReferralSettings({ offerings: { spring: { promoters: [] } } }), /top level/);
    assert.throws(() => validateReferralSettings({ offerings: { "Bad Slug": {} } }), /slug/);
  });

  it("files of one customer combine: keys from the later file, lists together", () => {
    const m = mergeReferralSettings([
      validateReferralSettings({ promoters: ["a@mail.net"], offerings: { spring: { windowDays: 10 } } }),
      validateReferralSettings({ attribution: "last", promoters: ["b@mail.net"] }),
    ]);
    assert.equal(m.attribution, "last");
    assert.deepEqual(m.promoters, ["a@mail.net", "b@mail.net"]);
    assert.equal(rulesFor(m, "spring").windowDays, 10);
  });

  it("who may share", () => {
    const s = validateReferralSettings({ promoters: ["promo@mail.net"], disabled: ["gone@mail.net", "promo2@mail.net"] });
    const r = rulesFor(s, "spring");
    const p = (email: string | null, enrolledThis = false, enrolledAny = false) => maySharePolicy(s, r, { email, enrolledThis, enrolledAny });
    assert.equal(p("student@mail.net", true), true);
    assert.equal(p("other@mail.net", false, true), false, "enrolled in another course only");
    assert.equal(p("promo@mail.net"), true, "an approved promoter");
    assert.equal(p("gone@mail.net", true), false, "disabled");
    assert.equal(p(null, true), false);
    assert.equal(maySharePolicy(s, { ...r, share: "enrolledAny" }, { email: "other@mail.net", enrolledThis: false, enrolledAny: true }), true);
    assert.equal(maySharePolicy(s, { ...r, share: "approved" }, { email: "student@mail.net", enrolledThis: true, enrolledAny: true }), false);
    assert.equal(maySharePolicy(s, { ...r, share: "anyone" }, { email: "x@mail.net", enrolledThis: false, enrolledAny: false }), true);
    assert.equal(maySharePolicy(s, { ...r, share: "anyone" }, { email: "gone@mail.net", enrolledThis: false, enrolledAny: false }), false);
  });

  it("which buyers count", () => {
    const r = rulesFor(DEFAULT_REFERRAL_SETTINGS, "spring");
    assert.equal(buyerEligible(r, { hadThisCourse: false, createdAtMs: 0 }, 100), true, "an older account, new to this course");
    assert.equal(buyerEligible(r, { hadThisCourse: true, createdAtMs: 0 }, 100), false);
    const strict = { ...r, eligible: "newAccounts" as const };
    assert.equal(buyerEligible(strict, { hadThisCourse: false, createdAtMs: 50_000 }, 100), false, "signed up before the click");
    assert.equal(buyerEligible(strict, { hadThisCourse: false, createdAtMs: 200_000 }, 100), true);
  });
});

function fakeStore(): StatsStore & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  const hash = (k: string) => (data.get(k) as Record<string, number>) ?? (data.set(k, {}), data.get(k) as Record<string, number>);
  const set = (k: string) => (data.get(k) as Set<string>) ?? (data.set(k, new Set()), data.get(k) as Set<string>);
  return {
    data,
    sadd: (async (k: string, ...m: string[]) => m.reduce((n, x) => (set(k).has(x) ? n : (set(k).add(x), n + 1)), 0)) as never,
    smembers: (async (k: string) => [...set(k)]) as never,
    hincrby: (async (k: string, f: string, by: number) => (hash(k)[f] = (hash(k)[f] ?? 0) + by)) as never,
    hgetall: (async (k: string) => (data.has(k) ? { ...hash(k) } : null)) as never,
    pfadd: (async (k: string, ...m: string[]) => m.reduce((n, x) => (set(k).has(x) ? n : (set(k).add(x), 1)), 0)) as never,
    pfcount: (async (k: string) => set(k).size) as never,
  };
}

describe("referral counters", () => {
  it("counts clicks, people, sign-ups and sources per course and referrer", async () => {
    const s = fakeStore();
    await recordClick(s, "spring", A, "v1", "reddit.com");
    await recordClick(s, "spring", A, "v1", "reddit.com");
    await recordClick(s, "spring", A, "v2", "direct");
    await recordClick(s, "spring", A, null, "t.me");
    await recordSignup(s, "spring", A);
    await recordClick(s, "fall", B, "v1", "direct");
    assert.deepEqual(await readStats(s, "spring", A), { clicks: 4, unique: 2, signups: 1, sources: { "reddit.com": 2, direct: 1, "t.me": 1 } });
    assert.deepEqual(await referrersWithClicks(s, "spring"), [A]);
    assert.deepEqual(topSources({ a: 1, b: 5, c: 3, d: 2 }, 2), [["b", 5], ["c", 3]]);
  });

  it("keeps at most 50 source hosts", async () => {
    const s = fakeStore();
    for (let i = 0; i < 55; i++) await recordClick(s, "spring", A, null, `site${i}.com`);
    const st = await readStats(s, "spring", A);
    assert.equal(Object.keys(st.sources).length, 51);
    assert.equal(st.sources.other, 5);
  });
});
