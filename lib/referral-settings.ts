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
 *   offerings:                # per course, overriding the keys above (not the lists)
 *     my-course: { attribution: last, windowDays: 30 }
 */
import { normalizeEmail } from "@/lib/students";
import type { Attribution } from "@/lib/referral-attribution";

export type ShareRule = "enrolled" | "enrolledAny" | "approved" | "anyone";
export type EligibleRule = "newCustomers" | "newAccounts";

export type ReferralRules = { attribution: Attribution; windowDays: number; share: ShareRule; eligible: EligibleRule };
export type ReferralSettings = ReferralRules & {
  promoters: string[];
  disabled: string[];
  offerings: Record<string, Partial<ReferralRules>>;
};

export const DEFAULT_REFERRAL_RULES: ReferralRules = { attribution: "first", windowDays: 60, share: "enrolled", eligible: "newCustomers" };
export const DEFAULT_REFERRAL_SETTINGS: ReferralSettings = { ...DEFAULT_REFERRAL_RULES, promoters: [], disabled: [], offerings: {} };

const SHARE = new Set<ShareRule>(["enrolled", "enrolledAny", "approved", "anyone"]);
const ELIGIBLE = new Set<EligibleRule>(["newCustomers", "newAccounts"]);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const fail = (where: string, msg: string): never => {
  throw new Error(`referrals.yaml: ${where} ${msg}`);
};
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function rules(o: Record<string, unknown>, where: string): Partial<ReferralRules> {
  const out: Partial<ReferralRules> = {};
  for (const k of Object.keys(o)) {
    if (!["attribution", "windowDays", "share", "eligible", "promoters", "disabled", "offerings"].includes(k)) fail(`${where}${k}`, "is not a known setting");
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

/** One file as written: only the keys it sets (defaults come after merging all files). */
export type ReferralSettingsFile = Partial<ReferralRules> & {
  promoters: string[];
  disabled: string[];
  offerings: Record<string, Partial<ReferralRules>>;
};

export function parseReferralSettingsFile(raw: unknown): ReferralSettingsFile {
  if (raw === null || raw === undefined) return { promoters: [], disabled: [], offerings: Object.create(null) };
  if (!isObj(raw)) return fail("", "root must be a mapping");
  const offerings: Record<string, Partial<ReferralRules>> = Object.create(null);
  if (raw.offerings !== undefined && raw.offerings !== null) {
    if (!isObj(raw.offerings)) fail("offerings", "must be a mapping of course slug to settings");
    for (const [slug, v] of Object.entries(raw.offerings as Record<string, unknown>)) {
      if (!SLUG_RE.test(slug)) fail(`offerings.${slug}`, "is not a course slug");
      if (!isObj(v)) fail(`offerings.${slug}`, "must be a mapping");
      const o = v as Record<string, unknown>;
      for (const k of ["promoters", "disabled", "offerings"]) if (k in o) fail(`offerings.${slug}.${k}`, "can only be set at the top level");
      offerings[slug] = rules(o, `offerings.${slug}.`);
    }
  }
  return {
    ...rules(raw, ""),
    promoters: emails(raw.promoters, "promoters"),
    disabled: emails(raw.disabled, "disabled"),
    offerings,
  };
}

/** Several files of one customer (one per source): keys a later file sets win, lists combine; then defaults. */
export function mergeReferralSettings(files: readonly ReferralSettingsFile[]): ReferralSettings {
  const out: ReferralSettings = { ...DEFAULT_REFERRAL_SETTINGS, offerings: Object.create(null) };
  for (const f of files) {
    if (f.attribution !== undefined) out.attribution = f.attribution;
    if (f.windowDays !== undefined) out.windowDays = f.windowDays;
    if (f.share !== undefined) out.share = f.share;
    if (f.eligible !== undefined) out.eligible = f.eligible;
    out.promoters = [...new Set([...out.promoters, ...f.promoters])];
    out.disabled = [...new Set([...out.disabled, ...f.disabled])];
    for (const [slug, r] of Object.entries(f.offerings)) out.offerings[slug] = { ...(out.offerings[slug] ?? {}), ...r };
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

/**
 * Whether this person's link counts for this course. `enrolledThis` / `enrolledAny`: they paid (not
 * refunded) or have a students.yaml row, for this course / any course of the customer.
 */
export function maySharePolicy(
  settings: ReferralSettings,
  rules: ReferralRules,
  person: { email: string | null; enrolledThis: boolean; enrolledAny: boolean }
): boolean {
  const e = person.email ? normalizeEmail(person.email) : null;
  if (!e || settings.disabled.includes(e)) return false;
  if (rules.share === "anyone") return true;
  if (settings.promoters.includes(e)) return true;
  if (rules.share === "enrolled") return person.enrolledThis;
  if (rules.share === "enrolledAny") return person.enrolledAny;
  return false; // approved: promoters only
}

/**
 * Whether a buyer can be credited to someone: never bought this course (refunded purchases and
 * students.yaml rows count as bought) and, with newAccounts, signed up after the click.
 */
export function buyerEligible(rules: ReferralRules, buyer: { hadThisCourse: boolean; createdAtMs: number | null }, clickAtSec: number): boolean {
  if (buyer.hadThisCourse) return false;
  if (rules.eligible === "newAccounts") return buyer.createdAtMs !== null && buyer.createdAtMs >= clickAtSec * 1000;
  return true;
}
