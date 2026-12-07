/**
 * Referral settings (#24): `config/referrals.yaml` in the customer's private users repository.
 * Every key is optional; without the file the defaults below apply.
 *
 *   attribution: first        # first | last: which click gets the credit
 *   windowDays: 60            # a click counts for purchases within this many days
 *   share: enrolled           # who gets links: enrolled (this course) | enrolledAny (any course of
 *                             # this customer) | approved (promoters only) | anyone (signed in)
 *   eligible: newCustomers    # newCustomers: never bought this course | newAccounts: also signed
 *                             # up after the click
 *   promoters: [a@example.com]  # may share without enrolling (with any `share` but anyone)
 *   disabled: [b@example.com]   # links that no longer count
 *   shareGroups: [xl-course-students]  # members of these groups (config/discounts.yaml) may share
 *                             # too, like promoters (e.g. past students who never bought here)
 *   notNewGroups: [xl-course-students] # buyers in these groups are not new: no referral credit
 *                             # and no referred discount for them
 *   offerings:                # per course, overriding the keys above (not the lists)
 *     my-course: { attribution: last, windowDays: 30 }
 *   rewards:                  # money; without it nobody gets anything (see docs/discounts.md)
 *     holdDays: 14            # the referrer's reward is due this long after the course starts
 *     cashbackDays: 180       # pay it back on a payment of the referrer's this recent (0: by hand only)
 *     referrer:               # what the referrer gets, by the date of the referred payment
 *       - { from: 2026-12-01, amount: 20 }
 *     referred:               # off the referred buyer's price, by the date they pay
 *       - { from: 2026-12-01, amount: 20 }
 */
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";
import type { Attribution } from "@/lib/referral-attribution";

export type ShareRule = "enrolled" | "enrolledAny" | "approved" | "anyone";
export type EligibleRule = "newCustomers" | "newAccounts";

export type ReferralRules = { attribution: Attribution; windowDays: number; share: ShareRule; eligible: EligibleRule };

/** An amount that applies from a date on (until the next step); amount 0 stops rewards. */
export type RateStep = { fromMs: number; amountMinor: number };
export type RewardRules = {
  /** Days after the course start (or a later payment) before the referrer's reward is due. */
  holdDays: number;
  /** Cashback only onto a payment of the referrer's made within this many days; 0: pay by hand only. */
  cashbackDays: number;
  /** The referrer's reward, by the referred payment's date. Empty: none. */
  referrer: RateStep[];
  /** Off the referred buyer's price, by the purchase date. Empty: none. */
  referred: RateStep[];
};
/** Per course: any key of the rules, and any key of the rewards. */
export type OfferingReferralRules = Partial<ReferralRules> & { rewards?: Partial<RewardRules> };

export type ReferralSettings = ReferralRules & {
  promoters: string[];
  disabled: string[];
  /** Groups of config/discounts.yaml whose members may share, like promoters. */
  shareGroups: string[];
  /** Groups of config/discounts.yaml whose members are never new buyers. */
  notNewGroups: string[];
  rewards: RewardRules;
  offerings: Record<string, OfferingReferralRules>;
};

export const DEFAULT_REFERRAL_RULES: ReferralRules = { attribution: "first", windowDays: 60, share: "enrolled", eligible: "newCustomers" };
export const DEFAULT_REWARD_RULES: RewardRules = { holdDays: 14, cashbackDays: 180, referrer: [], referred: [] };
export const DEFAULT_REFERRAL_SETTINGS: ReferralSettings = { ...DEFAULT_REFERRAL_RULES, promoters: [], disabled: [], shareGroups: [], notNewGroups: [], rewards: DEFAULT_REWARD_RULES, offerings: {} };

const SHARE = new Set<ShareRule>(["enrolled", "enrolledAny", "approved", "anyone"]);
const ELIGIBLE = new Set<EligibleRule>(["newCustomers", "newAccounts"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const fail = (where: string, msg: string): never => {
  throw new Error(`referrals.yaml: ${where} ${msg}`);
};
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function dateMs(v: unknown): number | null {
  // YAML turns an unquoted 2026-12-01 into a Date (midnight UTC).
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.getTime();
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(v.trim())) return null;
  const ms = Date.parse(v.trim().length === 10 ? `${v.trim()}T00:00:00Z` : v.trim());
  return Number.isNaN(ms) ? null : ms;
}

function rates(v: unknown, where: string): RateStep[] {
  if (v === null) return [];
  if (!Array.isArray(v)) return fail(where, "must be a list of { from: <date>, amount: <number> }");
  const out = v.map((x, i): RateStep => {
    if (!isObj(x)) return fail(`${where}[${i}]`, "must be a mapping with from: and amount:");
    for (const k of Object.keys(x)) if (k !== "from" && k !== "amount") fail(`${where}[${i}].${k}`, "is not a known setting");
    const fromMs = dateMs(x.from);
    if (fromMs === null) fail(`${where}[${i}].from`, "must be a date like 2026-12-01");
    const a = x.amount;
    // 19.99 * 100 is 1998.9999999999998: compare with a tolerance.
    if (typeof a !== "number" || !(a >= 0) || a > 10_000 || Math.abs(Math.round(a * 100) - a * 100) > 1e-6) {
      fail(`${where}[${i}].amount`, "must be an amount from 0 to 10000 with at most 2 decimals");
    }
    return { fromMs: fromMs!, amountMinor: Math.round((a as number) * 100) };
  });
  for (let i = 1; i < out.length; i++) if (out[i]!.fromMs <= out[i - 1]!.fromMs) fail(`${where}[${i}].from`, "must be later than the one before");
  return out;
}

function rewards(v: unknown, where: string): Partial<RewardRules> {
  if (v === null) return {};
  if (!isObj(v)) return fail(where, "must be a mapping");
  const out: Partial<RewardRules> = {};
  for (const k of Object.keys(v)) if (!["holdDays", "cashbackDays", "referrer", "referred"].includes(k)) fail(`${where}.${k}`, "is not a known setting");
  if (v.holdDays !== undefined) {
    if (!Number.isInteger(v.holdDays) || (v.holdDays as number) < 1 || (v.holdDays as number) > 365) fail(`${where}.holdDays`, "must be a whole number of days from 1 to 365");
    out.holdDays = v.holdDays as number;
  }
  if (v.cashbackDays !== undefined) {
    if (!Number.isInteger(v.cashbackDays) || (v.cashbackDays as number) < 0 || (v.cashbackDays as number) > 365) fail(`${where}.cashbackDays`, "must be a whole number of days from 0 to 365");
    out.cashbackDays = v.cashbackDays as number;
  }
  if (v.referrer !== undefined) out.referrer = rates(v.referrer, `${where}.referrer`);
  if (v.referred !== undefined) out.referred = rates(v.referred, `${where}.referred`);
  return out;
}

function rules(o: Record<string, unknown>, where: string): Partial<ReferralRules> {
  const out: Partial<ReferralRules> = {};
  for (const k of Object.keys(o)) {
    if (!["attribution", "windowDays", "share", "eligible", "promoters", "disabled", "shareGroups", "notNewGroups", "offerings", "rewards"].includes(k)) fail(`${where}${k}`, "is not a known setting");
  }
  if (o.attribution !== undefined) {
    if (o.attribution !== "first" && o.attribution !== "last") fail(`${where}attribution`, "must be first or last");
    out.attribution = o.attribution as Attribution;
  }
  if (o.windowDays !== undefined) {
    if (!Number.isInteger(o.windowDays) || (o.windowDays as number) < 1 || (o.windowDays as number) > 365) fail(`${where}windowDays`, "must be a whole number of days from 1 to 365");
    out.windowDays = o.windowDays as number;
  }
  if (o.share !== undefined) {
    if (!SHARE.has(o.share as ShareRule)) fail(`${where}share`, "must be enrolled, enrolledAny, approved or anyone");
    out.share = o.share as ShareRule;
  }
  if (o.eligible !== undefined) {
    if (!ELIGIBLE.has(o.eligible as EligibleRule)) fail(`${where}eligible`, "must be newCustomers or newAccounts");
    out.eligible = o.eligible as EligibleRule;
  }
  return out;
}

function emails(v: unknown, where: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return fail(where, "must be a list of emails");
  return v.map((e, i) => (typeof e === "string" && EMAIL_RE.test(e.trim()) ? normalizeEmail(e) : fail(`${where}[${i}]`, "must be an email")));
}

function groupIds(v: unknown, where: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return fail(where, "must be a list of group names from discounts.yaml");
  return v.map((g, i) => (typeof g === "string" && isSafeSlug(g.trim()) ? g.trim() : fail(`${where}[${i}]`, "must be a group name (lowercase letters, digits, -)")));
}

/** One file as written: only the keys it sets (defaults come after merging all files). */
export type ReferralSettingsFile = Partial<ReferralRules> & {
  promoters: string[];
  disabled: string[];
  shareGroups: string[];
  notNewGroups: string[];
  rewards: Partial<RewardRules>;
  offerings: Record<string, OfferingReferralRules>;
};

export function parseReferralSettingsFile(raw: unknown): ReferralSettingsFile {
  if (raw === null || raw === undefined) return { promoters: [], disabled: [], shareGroups: [], notNewGroups: [], rewards: {}, offerings: Object.create(null) };
  if (!isObj(raw)) return fail("", "root must be a mapping");
  const offerings: Record<string, OfferingReferralRules> = Object.create(null);
  if (raw.offerings !== undefined && raw.offerings !== null) {
    if (!isObj(raw.offerings)) fail("offerings", "must be a mapping of course slug to settings");
    for (const [slug, v] of Object.entries(raw.offerings as Record<string, unknown>)) {
      if (!isSafeSlug(slug)) fail(`offerings.${slug}`, "is not a course slug");
      if (!isObj(v)) fail(`offerings.${slug}`, "must be a mapping");
      const o = v as Record<string, unknown>;
      for (const k of ["promoters", "disabled", "shareGroups", "notNewGroups", "offerings"]) if (k in o) fail(`offerings.${slug}.${k}`, "can only be set at the top level");
      offerings[slug] = { ...rules(o, `offerings.${slug}.`), ...(o.rewards !== undefined ? { rewards: rewards(o.rewards, `offerings.${slug}.rewards`) } : {}) };
    }
  }
  return {
    ...rules(raw, ""),
    promoters: emails(raw.promoters, "promoters"),
    disabled: emails(raw.disabled, "disabled"),
    shareGroups: groupIds(raw.shareGroups, "shareGroups"),
    notNewGroups: groupIds(raw.notNewGroups, "notNewGroups"),
    rewards: raw.rewards !== undefined ? rewards(raw.rewards, "rewards") : {},
    offerings,
  };
}

/** Several files of one customer (one per source): keys a later file sets win, lists combine; then defaults. */
export function mergeReferralSettings(files: readonly ReferralSettingsFile[]): ReferralSettings {
  const out: ReferralSettings = { ...DEFAULT_REFERRAL_SETTINGS, rewards: { ...DEFAULT_REWARD_RULES }, offerings: Object.create(null) };
  for (const f of files) {
    out.rewards = { ...out.rewards, ...f.rewards };
    if (f.attribution !== undefined) out.attribution = f.attribution;
    if (f.windowDays !== undefined) out.windowDays = f.windowDays;
    if (f.share !== undefined) out.share = f.share;
    if (f.eligible !== undefined) out.eligible = f.eligible;
    out.promoters = [...new Set([...out.promoters, ...f.promoters])];
    out.disabled = [...new Set([...out.disabled, ...f.disabled])];
    out.shareGroups = [...new Set([...out.shareGroups, ...f.shareGroups])];
    out.notNewGroups = [...new Set([...out.notNewGroups, ...f.notNewGroups])];
    for (const [slug, r] of Object.entries(f.offerings)) {
      const prev = out.offerings[slug] ?? {};
      const rw = prev.rewards || r.rewards ? { rewards: { ...prev.rewards, ...r.rewards } } : {};
      out.offerings[slug] = { ...prev, ...r, ...rw };
    }
  }
  return out;
}

/** A single file, with defaults (tests, validation). */
export function validateReferralSettings(raw: unknown): ReferralSettings {
  return mergeReferralSettings([parseReferralSettingsFile(raw)]);
}

/** The rules for one course. */
export function rulesFor(settings: ReferralSettings, offering: string): ReferralRules {
  const o = Object.hasOwn(settings.offerings, offering) ? settings.offerings[offering]! : {};
  return { attribution: o.attribution ?? settings.attribution, windowDays: o.windowDays ?? settings.windowDays, share: o.share ?? settings.share, eligible: o.eligible ?? settings.eligible };
}

/** The reward settings for one course (its own keys over the top-level ones). */
export function rewardsFor(settings: ReferralSettings, offering: string): RewardRules {
  const o = Object.hasOwn(settings.offerings, offering) ? settings.offerings[offering]!.rewards ?? {} : {};
  return { ...settings.rewards, ...o };
}

/**
 * Whether this person's link counts for this course. `enrolledThis` / `enrolledAny`: they paid (not
 * refunded) or have a students.yaml row, for this course / any course of the customer.
 * `inShareGroup`: they are in one of `shareGroups` (shares like a promoter).
 */
export function maySharePolicy(
  settings: ReferralSettings,
  rules: ReferralRules,
  person: { email: string | null; enrolledThis: boolean; enrolledAny: boolean; inShareGroup?: boolean }
): boolean {
  const e = person.email ? normalizeEmail(person.email) : null;
  if (!e || settings.disabled.includes(e)) return false;
  if (rules.share === "anyone") return true;
  if (settings.promoters.includes(e) || person.inShareGroup) return true;
  if (rules.share === "enrolled") return person.enrolledThis;
  if (rules.share === "enrolledAny") return person.enrolledAny;
  return false; // approved: promoters only
}

/**
 * Whether a buyer can be credited to someone: never bought this course (refunded purchases and
 * students.yaml rows count as bought), not in one of `notNewGroups` (`inNotNewGroup`) and, with
 * newAccounts, signed up after the click.
 */
export function buyerEligible(
  rules: ReferralRules,
  buyer: { hadThisCourse: boolean; createdAtMs: number | null; inNotNewGroup?: boolean },
  clickAtSec: number
): boolean {
  if (buyer.hadThisCourse || buyer.inNotNewGroup) return false;
  if (rules.eligible === "newAccounts") return buyer.createdAtMs !== null && buyer.createdAtMs >= clickAtSec * 1000;
  return true;
}
