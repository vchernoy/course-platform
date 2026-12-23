import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  countingTouch,
  signedTouch,
  touchValid,
  type Touch,
  isBot,
  landingOffering,
  MAX_PROFILE_COURSES,
  mergeProfileEntry,
  parseSalesPageKey,
  referralLandingKey,
  salesPageKey,
  parseRefCookie,
  profilePatch,
  profileReferrals,
  type ProfileEntry,
  serializeRefCookie,
  sourceHost,
  withClick,
} from "../lib/referral-attribution";
import {
  buyerEligible,
  maySharePolicy,
  mergeReferralSettings,
  parseReferralSettingsFile,
  rulesFor,
  validateReferralSettings,
  DEFAULT_REFERRAL_SETTINGS,
} from "../lib/referral-settings";
import { referralCode } from "../lib/referrals";
import { syncReferralProfile } from "../lib/referral-profile";
import { readStats, recordClick, recordSignup, referrersWithClicks, topSources, type StatsStore } from "../lib/referral-stats";

const A = "user_AAAAAAAAAAAA";
const B = "user_BBBBBBBBBBBB";
const codeA = `${A}.aaaaaaaaaaaaaaaa`;
const codeB = `${B}.bbbbbbbbbbbbbbbb`;
const DAY = 86_400;
const ME_ID = "user_NEWNEWNEWNEW";
const t = (code: string, at: number): Touch => ({ code, at, sig: "x".repeat(16) });

describe("referral clicks in the cookie", () => {
  it("keeps the first and the last click per course", () => {
    let c = withClick([], "spring", t(codeA, 1000));
    c = withClick(c, "spring", t(codeB, 2000));
    assert.deepEqual(c, [{ offering: "spring", first: t(codeA, 1000), last: t(codeB, 2000) }]);
    assert.deepEqual(parseRefCookie(serializeRefCookie(c)), c);
  });

  it("keeps the most recent four courses and drops anything malformed", () => {
    let c = withClick([], "a", t(codeA, 1));
    for (const s of ["b", "c", "d", "e"]) c = withClick(c, s, t(codeA, 2));
    assert.deepEqual(c.map((e) => e.offering), ["e", "d", "c", "b"]);
    assert.deepEqual(withClick(c, "../x", t(codeA, 3)), c);
    assert.deepEqual(withClick(c, "f", t("user_x.short", 3)), c);
    assert.deepEqual(withClick(c, "f", { code: codeA, at: 3, sig: "" }), c, "unsigned");
    const sig = "y".repeat(16);
    assert.deepEqual(parseRefCookie(`spring~bad~1~${sig}~bad~2~${sig}!fall~${codeA}~5~${sig}~${codeA}~6~${sig}`), [
      { offering: "fall", first: { code: codeA, at: 5, sig }, last: { code: codeA, at: 6, sig } },
    ]);
    assert.deepEqual(parseRefCookie(`fall~${codeA}~5~${codeA}~6`), [], "the unsigned format of earlier builds is ignored");
    assert.deepEqual(parseRefCookie(codeA), [], "the old single-code cookie is ignored");
    assert.deepEqual(parseRefCookie(undefined), []);
  });

  it("only the landing page of a course takes a click", () => {
    assert.equal(landingOffering("/p/spring"), "spring");
    assert.equal(landingOffering("/p/spring/"), "spring");
    assert.equal(landingOffering("/p/spring/checkout"), null);
    assert.equal(landingOffering("/offerings/spring"), null);
    const long = "a".repeat(120);
    assert.equal(landingOffering(`/p/${long}`), long, "the full slug length (lib/slug.ts)");
    assert.equal(landingOffering(`/p/${long}a`), null);
    assert.equal(landingOffering("/p/bad--slug"), null);
  });
});

describe("referral clicks on a course's sales page (a site page)", () => {
  it("a site page link with its course takes a click under page and course; /p still takes the course", () => {
    assert.equal(referralLandingKey("/p/spring"), "spring");
    assert.equal(referralLandingKey("/p/spring", "other"), "spring", "c is only for site pages");
    assert.equal(referralLandingKey("/s/shop", "spring"), "shop/index:spring");
    assert.equal(referralLandingKey("/s/shop/", "spring"), "shop/index:spring");
    assert.equal(referralLandingKey("/s/shop/buy", "spring"), "shop/buy:spring");
    assert.equal(referralLandingKey("/s/shop/buy/", "spring"), "shop/buy:spring");
    // Without the course (c=), or a bad one: no click is kept.
    assert.equal(referralLandingKey("/s/shop/buy"), null);
    assert.equal(referralLandingKey("/s/shop/buy", null), null);
    assert.equal(referralLandingKey("/s/shop/buy", ""), null);
    assert.equal(referralLandingKey("/s/shop/buy", "../x"), null);
    assert.equal(referralLandingKey("/s/shop/buy", "a:b"), null);
    assert.equal(referralLandingKey("/s/shop/buy/more", "spring"), null);
    assert.equal(referralLandingKey("/s/bad--site", "spring"), null);
    assert.equal(referralLandingKey("/s/shop/Bad", "spring"), null);
    assert.equal(referralLandingKey("/dashboard", "spring"), null);
    assert.equal(landingOffering("/s/shop"), null, "discount-code links stay /p only");
  });
  it("its key is never a course slug, names the course, and round-trips through the cookie", async () => {
    assert.equal(salesPageKey("shop", "buy", "spring"), "shop/buy:spring");
    assert.deepEqual(parseSalesPageKey("shop/buy:spring"), { site: "shop", page: "buy", offering: "spring" });
    assert.equal(parseSalesPageKey("spring"), null);
    assert.equal(parseSalesPageKey("shop/buy"), null, "the course is required");
    assert.equal(parseSalesPageKey("shop/../x:spring"), null);
    assert.equal(parseSalesPageKey("../buy:spring"), null);
    assert.equal(parseSalesPageKey("shop/buy:spring:fall"), null);
    const secret = "own:test";
    const touch = await signedTouch(secret, "shop/buy:spring", codeA, 1000);
    const c = withClick(withClick([], "spring", t(codeB, 900)), "shop/buy:spring", touch);
    assert.deepEqual(parseRefCookie(serializeRefCookie(c)), c);
    // Signed for that page and course: not valid for the course itself, another page or another course.
    assert.equal(await touchValid(secret, "shop/buy:spring", touch), true);
    assert.equal(await touchValid(secret, "spring", touch), false);
    assert.equal(await touchValid(secret, "shop/index:spring", touch), false);
    assert.equal(await touchValid(secret, "shop/buy:fall", touch), false);
    assert.deepEqual(withClick([], "shop/buy", touch), [], "a key without the course isn't kept");
    assert.deepEqual(parseRefCookie(`shop/buy~${codeA}~5~${"y".repeat(16)}~${codeA}~6~${"y".repeat(16)}`), [], "nor read");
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

  describe("what a browser's clicks change (profilePatch)", () => {
    const now = 1000 * DAY * 1000;
    const click = (day: number, referrer = A): ProfileEntry => ({ first: { referrer, at: day * DAY }, last: { referrer, at: day * DAY } });
    const real = () => true;
    /** `n` stored courses c0, c1, …, each clicked a day after the one before, up to yesterday. */
    const stored = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, click(1000 - n + i)]));
    /** What is stored after the patch (null removes, as in Redis and Clerk). */
    const applied = (have: Record<string, ProfileEntry>, patch: Record<string, ProfileEntry | null>) =>
      profileReferrals({ referrals: Object.fromEntries(Object.entries({ ...have, ...patch }).filter(([, v]) => v !== null)) });

    it("adds and merges, and removes nothing below the cap", () => {
      const have = stored(MAX_PROFILE_COURSES - 1);
      assert.deepEqual(profilePatch(have, { fresh: click(1000, B) }, real, now), { fresh: click(1000, B) });
      assert.deepEqual(profilePatch(have, { c0: click(1000, B) }, real, now), { c0: { first: have.c0!.first, last: { referrer: B, at: 1000 * DAY } } });
    });

    it("a new course over the cap takes the place of the one clicked longest ago", () => {
      const have = stored(MAX_PROFILE_COURSES);
      const patch = profilePatch(have, { fresh: click(1000) }, real, now);
      assert.deepEqual(patch, { fresh: click(1000), c0: null });
      const kept = applied(have, patch);
      assert.equal(Object.keys(kept).length, MAX_PROFILE_COURSES);
      assert.deepEqual(profilePatch(kept, { fresh: click(1000) }, real, now), {}, "nothing more to write");
    });

    it("clicks no purchase can count any more go first, even recent ones", () => {
      const have = { ...stored(MAX_PROFILE_COURSES), c0: click(100), c1: click(999) };
      // c0 is older than any window; c1, clicked yesterday, isn't a course that takes clicks.
      assert.deepEqual(profilePatch(have, { x: click(1000), y: click(1000) }, (o) => o !== "c1", now), { x: click(1000), y: click(1000), c0: null, c1: null });
    });

    it("the browser's own courses always stay, even with the oldest clicks", () => {
      const have = stored(MAX_PROFILE_COURSES);
      const patch = profilePatch(have, { c0: click(900), old: click(1) }, real, now);
      assert.deepEqual(patch, { c0: { first: { referrer: A, at: 900 * DAY }, last: have.c0!.last }, old: click(1), c1: null });
    });

    it("a profile stored over the cap keeps working as it is, and is trimmed by the next new click", () => {
      const have = stored(MAX_PROFILE_COURSES + 60);
      assert.equal(Object.keys(profileReferrals({ referrals: have })).length, MAX_PROFILE_COURSES + 60);
      assert.deepEqual(profilePatch(have, { c0: have.c0! }, real, now), {}, "nothing new: nothing removed");
      const kept = applied(have, profilePatch(have, { fresh: click(1000) }, real, now));
      assert.equal(Object.keys(kept).length, MAX_PROFILE_COURSES);
      assert.ok(Object.hasOwn(kept, "fresh"));
      assert.ok(Object.hasOwn(kept, `c${MAX_PROFILE_COURSES + 59}`), "the latest stay");
      assert.ok(!Object.hasOwn(kept, "c0"));
    });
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
    const d = validateReferralSettings(undefined);
    assert.deepEqual({ ...d, offerings: { ...d.offerings } }, DEFAULT_REFERRAL_SETTINGS);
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

  it("files of one customer combine: keys a later file sets, lists together, defaults last", () => {
    const m = mergeReferralSettings([
      parseReferralSettingsFile({ share: "approved", eligible: "newAccounts", windowDays: 7, promoters: ["a@mail.net"], offerings: { spring: { windowDays: 10 } } }),
      parseReferralSettingsFile({ attribution: "last", promoters: ["b@mail.net"] }),
    ]);
    assert.equal(m.attribution, "last");
    assert.equal(m.share, "approved", "a file that doesn't set a key doesn't reset it");
    assert.equal(m.eligible, "newAccounts");
    assert.equal(m.windowDays, 7);
    assert.deepEqual(m.promoters, ["a@mail.net", "b@mail.net"]);
    assert.equal(rulesFor(m, "spring").windowDays, 10);
    assert.equal(mergeReferralSettings([]).windowDays, 60);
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

  it("shareGroups and notNewGroups: parsed, merged, top level only", () => {
    const s = validateReferralSettings({ shareGroups: ["xl-course-students"], notNewGroups: ["xl-course-students", "xl-all-buyers"] });
    assert.deepEqual(s.shareGroups, ["xl-course-students"]);
    assert.deepEqual(s.notNewGroups, ["xl-course-students", "xl-all-buyers"]);
    assert.deepEqual(validateReferralSettings(undefined).shareGroups, []);
    assert.throws(() => validateReferralSettings({ shareGroups: "xl" }), /shareGroups must be a list/);
    assert.throws(() => validateReferralSettings({ notNewGroups: ["Bad Name"] }), /notNewGroups\[0\]/);
    assert.throws(() => validateReferralSettings({ offerings: { spring: { shareGroups: ["x"] } } }), /only be set at the top level/);
    const m = mergeReferralSettings([parseReferralSettingsFile({ shareGroups: ["a"] }), parseReferralSettingsFile({ shareGroups: ["a", "b"] })]);
    assert.deepEqual(m.shareGroups, ["a", "b"]);
  });

  it("a share group member shares like a promoter; disabled still wins", () => {
    const s = validateReferralSettings({ disabled: ["gone@mail.net"] });
    const r = rulesFor(s, "spring");
    assert.equal(maySharePolicy(s, r, { email: "alum@mail.net", enrolledThis: false, enrolledAny: false, inShareGroup: true }), true);
    assert.equal(maySharePolicy(s, r, { email: "alum@mail.net", enrolledThis: false, enrolledAny: false }), false);
    assert.equal(maySharePolicy(s, { ...r, share: "approved" }, { email: "alum@mail.net", enrolledThis: false, enrolledAny: false, inShareGroup: true }), true);
    assert.equal(maySharePolicy(s, r, { email: "gone@mail.net", enrolledThis: true, enrolledAny: true, inShareGroup: true }), false);
  });

  it("which buyers count", () => {
    const r = rulesFor(DEFAULT_REFERRAL_SETTINGS, "spring");
    assert.equal(buyerEligible(r, { hadThisCourse: false, createdAtMs: 0 }, 100), true, "an older account, new to this course");
    assert.equal(buyerEligible(r, { hadThisCourse: true, createdAtMs: 0 }, 100), false);
    assert.equal(buyerEligible(r, { hadThisCourse: false, createdAtMs: 0, inNotNewGroup: true }, 100), false, "a past student is not new");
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
    assert.equal(await recordSignup(s, "spring", A, ME_ID), true);
    assert.equal(await recordSignup(s, "spring", A, ME_ID), false, "the same account counts once");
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

describe("moving clicks into the profile", () => {
  const SECRET = "own:test-secret";
  const ME = "user_MEMEMEMEMEMEME";
  process.env.REFERRAL_SECRET = "test-secret";
  delete process.env.KV_REST_API_URL;
  delete process.env.UPSTASH_REDIS_REST_URL;
  const code = (u: string) => referralCode(SECRET, u)!;

  // Clicks are kept only for offerings that exist and have a landing page.
  let tmp: string;
  const origCwd = process.cwd();
  before(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "referral-profile-")));
    const put = (rel: string, body: string) => {
      const file = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body, "utf8");
    };
    const offering = (extra: string) => `title: C\nformat: course\nmodules:\n  - slug: m1\n    title: M1\n    lessons:\n      - slug: l1\n        title: L1\n${extra}`;
    put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: acme\n");
    put("acme/content/offerings/spring/offering.yaml", offering("visibility: public\n"));
    put("acme/content/offerings/hidden/offering.yaml", offering("visibility: private\n"));
    put("acme/content/offerings/paused/offering.yaml", offering("visibility: unlisted\ndraft: true\n"));
    process.chdir(tmp);
  });
  after(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** A Clerk stand-in: privateMetadata.referrals deep-merges per course, like Clerk's merge. */
  const client = (writes: unknown[], db: { referrals: Record<string, unknown> } = { referrals: {} }) =>
    ({
      users: {
        updateUserMetadata: async (_id: string, m: { privateMetadata: { referrals: Record<string, unknown> } }) => {
          writes.push(m);
          Object.assign(db.referrals, m.privateMetadata.referrals);
          return {};
        },
        getUser: async () => ({ privateMetadata: { referrals: { ...db.referrals } } }),
      },
    }) as never;

  it("click times are signed: a backdated click doesn't verify", async () => {
    const real = await signedTouch(SECRET, "spring", code(A), 5000);
    assert.equal(await touchValid(SECRET, "spring", real), true);
    assert.equal(await touchValid(SECRET, "spring", { ...real, at: 1000 }), false);
    assert.equal(await touchValid(SECRET, "fall", real), false, "bound to the course");
    assert.equal(await touchValid("own:other", "spring", real), false);
  });

  it("keeps a valid click when the other one is the user's own link or forged", async () => {
    const own = await signedTouch(SECRET, "spring", code(ME), 1000);
    const other = await signedTouch(SECRET, "spring", code(B), 2000);
    const writes: unknown[] = [];
    const cookie = serializeRefCookie([{ offering: "spring", first: own, last: other }]);
    const r = await syncReferralProfile({ id: ME, createdAt: 0, privateMetadata: {} }, cookie, client(writes));
    assert.deepEqual({ ...r.spring }, { first: { referrer: B, at: 2000 }, last: { referrer: B, at: 2000 } });
    assert.equal(writes.length, 1);

    const forgedLast = { ...other, at: 500 };
    const r2 = await syncReferralProfile(
      { id: ME, createdAt: 0, privateMetadata: {} },
      serializeRefCookie([{ offering: "spring", first: await signedTouch(SECRET, "spring", code(A), 900), last: forgedLast }]),
      client([])
    );
    assert.deepEqual({ ...r2.spring }, { first: { referrer: A, at: 900 }, last: { referrer: A, at: 900 } });
  });

  it("only clicks for an offering with a landing page are stored, also while it is a draft", async () => {
    const entry = async (offering: string) => {
      const touch = await signedTouch(SECRET, offering, code(A), 1000);
      return { offering, first: touch, last: touch };
    };
    const writes: unknown[] = [];
    const cookie = serializeRefCookie([await entry("spring"), await entry("nosuch"), await entry("hidden"), await entry("paused")]);
    const r = await syncReferralProfile({ id: ME, createdAt: 0, privateMetadata: {} }, cookie, client(writes));
    assert.deepEqual(Object.keys(r).sort(), ["paused", "spring"]);
    assert.equal(writes.length, 1);
    // Clicks stored before for another slug stay where they are.
    const stored = { nosuch: { first: { referrer: B, at: 500 }, last: { referrer: B, at: 500 } } };
    const r2 = await syncReferralProfile({ id: ME, createdAt: 0, privateMetadata: { referrals: stored } }, cookie, client([], { referrals: { ...stored } }));
    assert.deepEqual(Object.keys(r2).sort(), ["nosuch", "paused", "spring"]);
  });

  it("nothing to write when the profile already has these clicks", async () => {
    const tA = await signedTouch(SECRET, "spring", code(A), 1000);
    const meta = { referrals: { spring: { first: { referrer: A, at: 1000 }, last: { referrer: A, at: 1000 } } } };
    const writes: unknown[] = [];
    await syncReferralProfile({ id: ME, createdAt: 0, privateMetadata: meta }, serializeRefCookie([{ offering: "spring", first: tA, last: tA }]), client(writes));
    assert.equal(writes.length, 0);
  });

  it("two syncs from stale copies of the profile keep both clicks", async () => {
    const db = { referrals: {} as Record<string, unknown> };
    const stale = { id: ME, createdAt: 0, privateMetadata: {} };
    const a = await signedTouch(SECRET, "spring", code(A), 1000);
    const b = await signedTouch(SECRET, "spring", code(B), 2000);
    // Tab 2 finishes last, from the same stale snapshot: it must not drop tab 1's earlier click.
    await syncReferralProfile(stale, serializeRefCookie([{ offering: "spring", first: a, last: a }]), client([], db));
    const r = await syncReferralProfile(stale, serializeRefCookie([{ offering: "spring", first: b, last: b }]), client([], db));
    assert.deepEqual({ ...r.spring }, { first: { referrer: A, at: 1000 }, last: { referrer: B, at: 2000 } });
    assert.deepEqual(db.referrals.spring, { first: { referrer: A, at: 1000 }, last: { referrer: B, at: 2000 } });
  });
});
