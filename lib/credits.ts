/**
 * Course credits: instead of a refund, the owner gives a student credit towards a later class
 * (Admin → the course → Enrollments → Give a credit). Pure (no file access).
 *
 * A credit is a write-once file in the customer's enrollments source, `config/credits/<id>.yaml`. It
 * belongs to one email: at checkout it comes off that buyer's price automatically, after the other
 * discounts and their limits (a credit is money the student already paid, not a promotion), at most
 * once. When it covers the whole price there is nothing to pay: the student enrolls without Stripe
 * and a redemption, `config/credit-enrollments/<credit id>.yaml`, is their enrollment (write-once
 * per credit, so a credit is never used twice). A credit used towards a paid checkout is recorded
 * in that enrollment's `discounts`, like any discount.
 */
import { cleanName } from "@/lib/account-name";
import { isIsoCalendarDate } from "@/lib/dates";
import { isSafeSlug } from "@/lib/slug";

export const CREDITS_DIR = "config/credits";
export const CREDIT_ENROLLMENTS_DIR = "config/credit-enrollments";
/** Below Stripe's minimum charge, a credit covers the rest: the student pays nothing. */
export const STRIPE_MIN_MINOR = 50;

const CREDIT_ID_RE = /^credit-[a-z0-9]{12}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USER_ID = /^user_[A-Za-z0-9]{10,64}$/;

export type Credit = {
  id: string;
  email: string;
  /** The name on their account, when the platform gave the credit from it (a referral reward). */
  name?: string;
  /** Minor units off, in `currency`; or `percent` of the price (100: a free seat). One of the two. */
  amount?: number;
  currency?: string;
  percent?: number;
  /** Courses it can be used for; "all": any course of this customer. */
  offerings: "all" | string[];
  /** Last day it can be used (inclusive, UTC). */
  until?: string;
  /** The course it was given for (for the owner's reports). */
  fromOffering?: string;
  createdAt: string;
  source: "platform";
};

/** A credit used for a free enrollment: the student's access to that course. */
export type CreditEnrollment = {
  creditId: string;
  email: string;
  /** The name on the student's account when they enrolled, if it had one. */
  name?: string;
  userId?: string;
  offering: string;
  enrolledAt: string;
  /** Last day with access (inclusive, UTC); omitted means no end date. */
  until?: string;
  /** Other discounts that applied before the credit (they count as used, like on a paid record). */
  discounts?: string[];
  /** Ticked "email me about future classes" (consent to the mailing list). */
  newsOptIn?: true;
  source: "credit";
};

export function isCreditId(id: string): boolean {
  return CREDIT_ID_RE.test(id);
}

export function newCreditId(random: () => number = Math.random): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 12; i++) s += chars[Math.floor(random() * chars.length)];
  return `credit-${s}`;
}

export function creditPath(id: string): string {
  if (!isCreditId(id)) throw new Error(`unexpected credit id ${JSON.stringify(id)}`);
  return `${CREDITS_DIR}/${id}.yaml`;
}

export function creditEnrollmentPath(creditId: string): string {
  if (!isCreditId(creditId)) throw new Error(`unexpected credit id ${JSON.stringify(creditId)}`);
  return `${CREDIT_ENROLLMENTS_DIR}/${creditId}.yaml`;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : v instanceof Date ? v.toISOString() : "");
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : str(v));

export function validateCredit(raw: unknown): Credit {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("credit must be a mapping");
  const r = raw as Record<string, unknown>;
  const out: Credit = { id: str(r.id), email: str(r.email).toLowerCase(), offerings: "all", createdAt: str(r.createdAt), source: "platform" };
  if (!isCreditId(out.id)) throw new Error("id must be credit-<12 letters or digits>");
  if (!EMAIL_RE.test(out.email)) throw new Error("email is not an email address");
  if (Number.isNaN(Date.parse(out.createdAt))) throw new Error("createdAt must be a timestamp");
  if (r.source !== "platform") throw new Error('source must be "platform"');
  const name = cleanName(r.name);
  if (name) out.name = name;
  if ((r.amount === undefined) === (r.percent === undefined)) throw new Error("set amount or percent (one of them)");
  if (r.amount !== undefined) {
    if (!Number.isInteger(r.amount) || (r.amount as number) <= 0) throw new Error("amount must be a positive whole number of minor units");
    if (typeof r.currency !== "string" || !/^[a-z]{3}$/.test(r.currency)) throw new Error("amount needs a 3-letter currency");
    out.amount = r.amount as number;
    out.currency = r.currency;
  } else {
    if (typeof r.percent !== "number" || !(r.percent > 0) || r.percent > 100) throw new Error("percent must be more than 0 and at most 100");
    out.percent = r.percent;
  }
  if (r.offerings !== undefined && r.offerings !== "all") {
    if (!Array.isArray(r.offerings) || !r.offerings.length || !r.offerings.every((o) => typeof o === "string" && isSafeSlug(o))) {
      throw new Error('offerings must be "all" or a list of course slugs');
    }
    out.offerings = r.offerings as string[];
  }
  if (r.until !== undefined) {
    if (!isIsoCalendarDate(day(r.until))) throw new Error("until must be YYYY-MM-DD");
    out.until = day(r.until);
  }
  if (r.fromOffering !== undefined) {
    if (typeof r.fromOffering !== "string" || !isSafeSlug(r.fromOffering)) throw new Error("fromOffering must be a course slug");
    out.fromOffering = r.fromOffering;
  }
  return out;
}

export function validateCreditEnrollment(raw: unknown): CreditEnrollment {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("credit enrollment must be a mapping");
  const r = raw as Record<string, unknown>;
  const out: CreditEnrollment = { creditId: str(r.creditId), email: str(r.email).toLowerCase(), offering: str(r.offering), enrolledAt: str(r.enrolledAt), source: "credit" };
  if (!isCreditId(out.creditId)) throw new Error("creditId must be a credit id");
  if (!EMAIL_RE.test(out.email)) throw new Error("email is not an email address");
  if (!isSafeSlug(out.offering)) throw new Error("offering must be a course slug");
  if (Number.isNaN(Date.parse(out.enrolledAt))) throw new Error("enrolledAt must be a timestamp");
  if (r.source !== "credit") throw new Error('source must be "credit"');
  // An unusable name is left out; the enrollment stays.
  const name = cleanName(r.name);
  if (name) out.name = name;
  if (r.userId !== undefined) {
    if (typeof r.userId !== "string" || !USER_ID.test(r.userId)) throw new Error("userId must be a user id");
    out.userId = r.userId;
  }
  if (r.until !== undefined) {
    if (!isIsoCalendarDate(day(r.until))) throw new Error("until must be YYYY-MM-DD");
    out.until = day(r.until);
  }
  if (r.discounts !== undefined) {
    if (!Array.isArray(r.discounts) || !r.discounts.every((x) => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(x))) throw new Error("discounts must be a list of ids");
    if (r.discounts.length) out.discounts = r.discounts as string[];
  }
  if (r.newsOptIn !== undefined) {
    if (r.newsOptIn !== true) throw new Error("newsOptIn must be true when set");
    out.newsOptIn = true;
  }
  return out;
}

const q = (s: string) => JSON.stringify(s);

export function serializeCredit(c: Credit): string {
  return [
    "# Written by the course platform: a credit towards a later class. Delete it to take the credit back (if unused).",
    `id: ${c.id}`,
    `email: ${q(c.email)}`,
    ...(c.name ? [`name: ${q(c.name)}`] : []),
    ...(c.amount !== undefined ? [`amount: ${c.amount}`, `currency: ${c.currency}`] : [`percent: ${c.percent}`]),
    c.offerings === "all" ? "offerings: all" : `offerings: [${c.offerings.map(q).join(", ")}]`,
    ...(c.until ? [`until: "${c.until}"`] : []),
    ...(c.fromOffering ? [`fromOffering: ${q(c.fromOffering)}`] : []),
    `createdAt: "${c.createdAt}"`,
    "source: platform",
    "",
  ].join("\n");
}

export function serializeCreditEnrollment(e: CreditEnrollment): string {
  return [
    "# Written by the course platform: an enrollment paid with a credit. Delete it to revoke access.",
    `creditId: ${e.creditId}`,
    `email: ${q(e.email)}`,
    ...(e.name ? [`name: ${q(e.name)}`] : []),
    ...(e.userId ? [`userId: ${e.userId}`] : []),
    `offering: ${q(e.offering)}`,
    `enrolledAt: "${e.enrolledAt}"`,
    ...(e.until ? [`until: "${e.until}"`] : []),
    ...(e.discounts?.length ? [`discounts: [${e.discounts.map(q).join(", ")}]`] : []),
    ...(e.newsOptIn ? ["newsOptIn: true"] : []),
    "source: credit",
    "",
  ].join("\n");
}

/** The credits given for this course (whatever course they can be used for), newest first. */
export function creditsGivenFor(credits: readonly Credit[], offering: string): Credit[] {
  return credits.filter((c) => c.fromOffering === offering).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Whether this credit can be used by this buyer, for this course, now (ignoring whether it was used). */
export function creditApplies(c: Credit, email: string, offering: string, currency: string, nowMs: number): boolean {
  if (c.email !== email.trim().toLowerCase()) return false;
  if (c.offerings !== "all" && !c.offerings.includes(offering)) return false;
  if (c.until && nowMs >= Date.parse(`${c.until}T00:00:00Z`) + 86_400_000) return false;
  if (c.amount !== undefined && c.currency !== currency) return false;
  return true;
}

/** What a credit takes off a price (minor units), at most the price. */
export function creditValue(c: Credit, priceMinor: number): number {
  const v = c.amount !== undefined ? c.amount : Math.round((priceMinor * (c.percent ?? 0)) / 100);
  return Math.max(0, Math.min(priceMinor, v));
}

/**
 * The credit to use for a purchase: the one worth the most against this price (one per purchase),
 * among this buyer's unused ones; and the price after it (0 when what's left is below Stripe's minimum).
 */
export function bestCredit(
  credits: readonly Credit[],
  used: ReadonlySet<string>,
  buyer: { email: string; offering: string; currency: string; priceMinor: number; nowMs: number }
): { credit: Credit; savedMinor: number; totalMinor: number } | null {
  let best: { credit: Credit; savedMinor: number; totalMinor: number } | null = null;
  for (const c of credits) {
    if (used.has(c.id) || !creditApplies(c, buyer.email, buyer.offering, buyer.currency, buyer.nowMs)) continue;
    const saved = creditValue(c, buyer.priceMinor);
    if (saved <= 0 || (best && saved <= best.savedMinor)) continue;
    const left = buyer.priceMinor - saved;
    best = { credit: c, savedMinor: left < STRIPE_MIN_MINOR ? buyer.priceMinor : saved, totalMinor: left < STRIPE_MIN_MINOR ? 0 : left };
  }
  return best;
}
