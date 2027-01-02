import fs from "fs";
import {
  foldQuestions,
  QUESTION_STATUS_DIR,
  QUESTIONS_DIR,
  validateQuestion,
  validateQuestionStatus,
  type Question,
  type QuestionStatusEvent,
  type QuestionWithStatus,
} from "@/lib/questions";
import {
  CONTACT_DIR,
  CONTACT_STATUS_DIR,
  foldContactMessages,
  validateContactMessage,
  validateContactStatus,
  type ContactMessage,
  type ContactStatusEvent,
  type ContactWithStatus,
} from "@/lib/contact";
import { CONTACT_REPLIES_DIR, QUESTION_REPLIES_DIR, validateReply, type Reply } from "@/lib/replies";
import path from "path";
import yaml from "yaml";
import { contentRoots, readContentFile } from "@/lib/content-roots";
import { isIsoCalendarDate } from "./dates";
import { cleanName } from "@/lib/account-name";
import { isSafeSlug } from "@/lib/slug";
import { fileErrorText } from "@/lib/yaml-error-text";
import { foldHousehold, HOUSEHOLD_DIR, validateHouseholdEvent, type Household, type HouseholdEvent } from "@/lib/household";
import { CREDIT_ENROLLMENTS_DIR, CREDITS_DIR, validateCredit, validateCreditEnrollment, type Credit, type CreditEnrollment } from "@/lib/credits";
import { DISCOUNT_CODE_STOPS_DIR, DISCOUNT_CODES_DIR, validateDiscountCode, validateDiscountCodeStop, type AdminDiscountCode, type DiscountCodeStop } from "@/lib/discount-codes";
import { ACCESS_CHANGES_DIR, validateAccessChange, type AccessChange } from "@/lib/access-changes";
import { disputeHolds, DISPUTES_DIR, validateDisputeRecord, type DisputeHold, type DisputeMark, type DisputeRecord } from "@/lib/disputes";
import { parseYaml } from "@/lib/parse-yaml";
import { REFERRAL_PAYOUTS_DIR, validateReferralPayout, type ReferralPayout } from "@/lib/referral-rewards";

/**
 * Paid enrollments recorded by the Stripe webhook (#21): one YAML file per checkout, under
 * `config/enrollments/<yyyy-mm>/<checkout session id>.yaml` in the customer's users source. Files are
 * never edited by the platform after they are written; to revoke access, delete the file (or give an
 * earlier `until`), to extend it, add a row in students.yaml (the most generous access wins).
 */
export type EnrollmentRecord = {
  email: string;
  offering: string;
  /** Last day with access (inclusive, UTC); omitted means no end date. */
  until?: string;
  userId?: string;
  name?: string;
  /** ISO timestamp of the payment. */
  paidAt: string;
  /** Amount in minor units (48000 = $480.00) and currency, as charged. */
  amount?: number;
  currency?: string;
  promoCode?: string;
  /** Price before discounts, in minor units (only when discounts applied). */
  listAmount?: number;
  /** Ids of the discounts that applied (config/discounts.yaml); used to count uses. */
  discounts?: string[];
  /** Discount codes the buyer entered that applied. */
  codes?: string[];
  /** Clerk user id of who referred this buyer with a referral link (#24; lib/referrals.ts). */
  referredBy?: string;
  /** The buyer ticked "email me about future classes" at checkout: consent to the mailing list (Kit). */
  newsOptIn?: true;
  stripeSession: string;
  source: "stripe";
};

export const ENROLLMENTS_DIR = path.join("config", "enrollments");
export const REFUNDS_DIR = path.join("config", "refunds");
/** Our copies of signed-in people's "Notify me" sign-ups (lib/enrollment-writer.ts writeSubscriberRecord). */
export const SUBSCRIBERS_DIR = "config/subscribers";

/**
 * A full refund of a platform checkout, written by the Stripe webhook (`charge.refunded`) under
 * `config/refunds/<yyyy-mm>/<checkout session id>.yaml`. The enrollment record stays as it was (the
 * payment happened); a refund record next to it means that checkout no longer grants access and no
 * longer counts as a discount use. Delete the refund file to restore access.
 */
export type RefundRecord = {
  stripeSession: string;
  offering: string;
  /** ISO timestamp of the refund. */
  refundedAt: string;
  /** Refunded amount in minor units, and currency. */
  amount?: number;
  currency?: string;
  source: "stripe";
  /** Never in a refund file: the lost dispute (lib/disputes.ts) this refund stands for. */
  dispute?: string;
};

/**
 * A paid record as loaded: `refund` when it was refunded in full or its dispute was lost, else
 * `dispute` while a card dispute of it is open. With either, it gives no access.
 */
export type LoadedEnrollmentRecord = EnrollmentRecord & { refund?: RefundRecord; dispute?: DisputeHold };

const SESSION_RE = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Repository-relative path of a record: config/enrollments/2027-03/cs_live_….yaml */
export function enrollmentRecordPath(record: Pick<EnrollmentRecord, "paidAt" | "stripeSession">): string {
  if (!SESSION_RE.test(record.stripeSession)) throw new Error(`unexpected checkout session id ${JSON.stringify(record.stripeSession)}`);
  const month = record.paidAt.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error(`unexpected paidAt ${JSON.stringify(record.paidAt)}`);
  return `config/enrollments/${month}/${record.stripeSession}.yaml`;
}

/** Repository-relative path of a refund: config/refunds/2027-03/cs_live_….yaml */
export function refundRecordPath(refund: Pick<RefundRecord, "refundedAt" | "stripeSession">): string {
  if (!SESSION_RE.test(refund.stripeSession)) throw new Error(`unexpected checkout session id ${JSON.stringify(refund.stripeSession)}`);
  const month = refund.refundedAt.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error(`unexpected refundedAt ${JSON.stringify(refund.refundedAt)}`);
  return `config/refunds/${month}/${refund.stripeSession}.yaml`;
}

export function serializeRefundRecord(refund: RefundRecord): string {
  const header = "# Written by the course platform after a full Stripe refund. Delete this file to restore access.\n";
  return header + yaml.stringify(refund, { lineWidth: 0 });
}

export function validateRefundRecord(raw: unknown): RefundRecord {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("refund must be a mapping");
  const r = raw as Record<string, unknown>;
  const stripeSession = typeof r.stripeSession === "string" ? r.stripeSession.trim() : "";
  if (!SESSION_RE.test(stripeSession)) throw new Error("stripeSession must be a Stripe checkout session id");
  const offering = typeof r.offering === "string" ? r.offering.trim() : "";
  if (!isSafeSlug(offering)) throw new Error("offering must be an offering slug");
  const refundedAt = r.refundedAt instanceof Date ? r.refundedAt.toISOString() : typeof r.refundedAt === "string" ? r.refundedAt.trim() : "";
  if (Number.isNaN(Date.parse(refundedAt))) throw new Error("refundedAt must be a timestamp");
  if (r.source !== "stripe") throw new Error('source must be "stripe"');
  const out: RefundRecord = { stripeSession, offering, refundedAt, source: "stripe" };
  if (r.amount !== undefined) {
    if (typeof r.amount !== "number" || !Number.isInteger(r.amount) || r.amount < 0) throw new Error("amount must be a whole number of minor units");
    out.amount = r.amount;
  }
  if (r.currency !== undefined) {
    if (typeof r.currency !== "string" || !/^[a-z]{3}$/.test(r.currency)) throw new Error("currency must be a 3-letter code");
    out.currency = r.currency;
  }
  return out;
}

export function serializeEnrollmentRecord(record: EnrollmentRecord): string {
  const header = "# Written by the course platform after a Stripe payment. Delete this file to revoke access.\n";
  return header + yaml.stringify(record, { lineWidth: 0 });
}

/** Validates a parsed record; throws with a message naming the problem. */
export function validateEnrollmentRecord(raw: unknown): EnrollmentRecord {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("record must be a mapping");
  const r = raw as Record<string, unknown>;
  const str = (key: string, required: boolean): string | undefined => {
    const v = r[key];
    if (v === undefined || v === null) {
      if (required) throw new Error(`${key} is required`);
      return undefined;
    }
    if (typeof v !== "string" || !v.trim()) throw new Error(`${key} must be a non-empty string`);
    return v.trim();
  };
  const email = str("email", true)!;
  if (!EMAIL_RE.test(email)) throw new Error("email is not an email address");
  const offering = str("offering", true)!;
  if (!isSafeSlug(offering)) throw new Error("offering must be an offering slug");
  // YAML may turn an unquoted date into a Date.
  const untilRaw = r.until instanceof Date ? r.until.toISOString().slice(0, 10) : str("until", false);
  if (untilRaw !== undefined && !isIsoCalendarDate(untilRaw)) throw new Error("until must be YYYY-MM-DD");
  const paidAt = r.paidAt instanceof Date ? r.paidAt.toISOString() : str("paidAt", true)!;
  if (Number.isNaN(Date.parse(paidAt))) throw new Error("paidAt must be a timestamp");
  const stripeSession = str("stripeSession", true)!;
  if (!SESSION_RE.test(stripeSession)) throw new Error("stripeSession must be a Stripe checkout session id");
  if (r.source !== "stripe") throw new Error('source must be "stripe"');
  if (r.amount !== undefined && (typeof r.amount !== "number" || !Number.isInteger(r.amount) || r.amount < 0)) {
    throw new Error("amount must be a whole number of minor units");
  }
  const out: EnrollmentRecord = { email, offering, paidAt, stripeSession, source: "stripe" };
  if (untilRaw) out.until = untilRaw;
  for (const key of ["userId", "name", "currency", "promoCode"] as const) {
    const v = str(key, false);
    if (v) out[key] = v;
  }
  if (typeof r.amount === "number") out.amount = r.amount;
  if (r.listAmount !== undefined) {
    if (typeof r.listAmount !== "number" || !Number.isInteger(r.listAmount) || r.listAmount < 0) throw new Error("listAmount must be a whole number of minor units");
    out.listAmount = r.listAmount;
  }
  for (const key of ["discounts", "codes"] as const) {
    const v = r[key];
    if (v === undefined) continue;
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(x))) {
      throw new Error(`${key} must be a list of ids`);
    }
    if (v.length) out[key] = v as string[];
  }
  if (r.referredBy !== undefined) {
    if (typeof r.referredBy !== "string" || !/^user_[A-Za-z0-9]{10,64}$/.test(r.referredBy)) throw new Error("referredBy must be a user id");
    out.referredBy = r.referredBy;
  }
  if (r.newsOptIn !== undefined) {
    if (r.newsOptIn !== true) throw new Error("newsOptIn must be true when set");
    out.newsOptIn = true;
  }
  return out;
}

const MAX_DEPTH = 3;

function listYamlFiles(dir: string, depth = 0): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(/*turbopackIgnore: true*/ dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    const p = path.join(/*turbopackIgnore: true*/ dir, e.name);
    if (e.isDirectory() && depth < MAX_DEPTH) out.push(...listYamlFiles(p, depth + 1));
    else if (e.isFile() && /\.ya?ml$/.test(e.name)) out.push(p);
  }
  return out.sort();
}

function loadValidated<T>(customer: string, dir: string, validate: (raw: unknown) => T, label: string): T[] {
  const out: T[] = [];
  for (const root of contentRoots()) {
    if (root.customer !== customer) continue;
    for (const file of listYamlFiles(path.join(/*turbopackIgnore: true*/ root.dir, dir))) {
      try {
        out.push(validate(parseYaml(readContentFile(file))));
      } catch (e) {
        // No PII: a repository-relative path (checkout id) and the validation message.
        console.error(`[${label}] skipped ${path.relative(root.dir, file)}: ${fileErrorText(e)}`);
      }
    }
  }
  return out;
}

/** Full refunds recorded for the customer, by checkout session id. */
export function loadRefunds(customer: string): Map<string, RefundRecord> {
  return new Map(loadValidated(customer, REFUNDS_DIR, validateRefundRecord, "refunds").map((r) => [r.stripeSession, r]));
}

/** Every recorded event of the customer's card disputes (lib/disputes.ts). */
export function loadDisputes(customer: string): DisputeRecord[] {
  return loadValidated(customer, DISPUTES_DIR, validateDisputeRecord, "disputes");
}

/** A lost dispute as the full refund it amounts to: the bank gave the buyer the money back. */
function lostAsRefund(record: EnrollmentRecord, hold: DisputeHold): RefundRecord {
  return {
    stripeSession: record.stripeSession,
    offering: record.offering,
    refundedAt: hold.at,
    ...(hold.amount !== undefined ? { amount: hold.amount } : {}),
    ...(hold.currency ? { currency: hold.currency } : {}),
    source: "stripe",
    dispute: hold.dispute,
  };
}

/**
 * Every paid record, refunded and disputed ones included and marked (for reports such as the admin
 * page). `live`: disputes a person's live state knows of, which the deployed files may not have yet.
 */
export function loadAllEnrollmentRecords(customer: string, live: readonly DisputeMark[] = []): LoadedEnrollmentRecord[] {
  const refunds = loadRefunds(customer);
  const holds = disputeHolds([...loadDisputes(customer), ...live]);
  // One record per checkout: a copy of a file (say, moved to another month's folder) never counts twice.
  const seen = new Set<string>();
  const records = loadValidated(customer, ENROLLMENTS_DIR, validateEnrollmentRecord, "enrollments").filter((r) => {
    if (!seen.has(r.stripeSession)) return seen.add(r.stripeSession), true;
    console.error(`[enrollments] ${r.stripeSession} is recorded more than once; counted once`);
    return false;
  });
  return records.map((r) => {
    const hold = holds.get(r.stripeSession);
    const refund = refunds.get(r.stripeSession) ?? (hold?.state === "lost" ? lostAsRefund(r, hold) : undefined);
    return refund ? { ...r, refund } : hold ? { ...r, dispute: hold } : r;
  });
}

/**
 * Every valid enrollment record in the customer's sources that gives access: refunded checkouts and
 * ones with an open dispute are left out. A file that does not parse is logged and skipped, so one
 * bad file never locks other students out; records are written by the platform and validated before
 * writing, so this should not happen in practice.
 */
export function loadEnrollmentRecords(customer: string, live: readonly DisputeMark[] = []): EnrollmentRecord[] {
  return loadAllEnrollmentRecords(customer, live)
    .filter((r) => !r.refund && !r.dispute)
    .map(({ refund: _refund, dispute: _dispute, ...r }) => r);
}

/**
 * The records whose discounts and credits count as used: all but the refunded. A payment with an open
 * dispute keeps its uses: nobody else may take them while it may still be won.
 */
export function loadPaidUses(customer: string): EnrollmentRecord[] {
  return loadAllEnrollmentRecords(customer)
    .filter((r) => !r.refund)
    .map(({ refund: _refund, dispute: _dispute, ...r }) => r);
}

/** Household events (#96) of the customer, as written; see lib/household.ts. */
export function loadHouseholdEvents(customer: string): HouseholdEvent[] {
  return loadValidated(customer, HOUSEHOLD_DIR, validateHouseholdEvent, "household");
}

/** The current household of every payment of the customer, by checkout session id. */
export function loadHouseholds(customer: string): Map<string, Household> {
  return foldHousehold(loadHouseholdEvents(customer));
}

/**
 * Household members who have access: members of a payment that still counts (not refunded), with the
 * payer's offering, `until` and payment day
 * (`joined`, for limited recordings). A household whose payment record is missing or for another offering
 * grants nothing.
 */
export function householdAccessRows(records: readonly EnrollmentRecord[], households: ReadonlyMap<string, Household>): { email: string; offering: string; until?: string; joined: string; payer: string; approvedAt: string }[] {
  const out: { email: string; offering: string; until?: string; joined: string; payer: string; approvedAt: string }[] = [];
  for (const r of records) {
    const h = households.get(r.stripeSession);
    if (!h || h.offering !== r.offering) continue;
    for (const m of h.members) out.push({ email: m.email, offering: r.offering, ...(r.until ? { until: r.until } : {}), joined: r.paidAt.slice(0, 10), payer: r.email, approvedAt: m.approvedAt });
  }
  return out;
}
/**
 * A place in another buyer's household (#96) for this offering, from a purchase that isn't refunded
 * or held by a dispute, and whose access hasn't ended (`today`, YYYY-MM-DD). Emails compare trimmed and lowercased.
 */
export function hasHouseholdAccess(
  records: readonly (EnrollmentRecord & { refund?: unknown; dispute?: unknown })[],
  households: ReadonlyMap<string, Household>,
  email: string,
  offering: string,
  today: string
): boolean {
  const norm = (s: string) => s.trim().toLowerCase();
  const e = norm(email);
  return householdAccessRows(records.filter((r) => !r.refund && !r.dispute), households).some(
    (m) => m.offering === offering && norm(m.email) === e && norm(m.payer) !== e && (!m.until || m.until >= today)
  );
}
/** Paid referral rewards (#24), by the referred checkout session id. */
export function loadReferralPayouts(customer: string): Map<string, ReferralPayout> {
  return new Map(loadValidated(customer, REFERRAL_PAYOUTS_DIR, validateReferralPayout, "referral-payouts").map((p) => [p.referredSession, p]));
}

/** Credits towards a later class given by the owner (lib/credits.ts). */
export function loadCredits(customer: string): Credit[] {
  return loadValidated(customer, CREDITS_DIR, validateCredit, "credits");
}

/** Enrollments paid in full with a credit (lib/credits.ts), one per credit. */
export function loadCreditEnrollments(customer: string): CreditEnrollment[] {
  return loadValidated(customer, CREDIT_ENROLLMENTS_DIR, validateCreditEnrollment, "credit-enrollments");
}

/** Owners' access changes (lib/access-changes.ts), all offerings of the customer. */
export function loadAccessChanges(customer: string): AccessChange[] {
  return loadValidated(customer, ACCESS_CHANGES_DIR, validateAccessChange, "access-changes");
}

/** Discounts and promo codes made in the admin (lib/discount-codes.ts), and their stops. */
export function loadDiscountCodes(customer: string): { codes: AdminDiscountCode[]; stops: DiscountCodeStop[] } {
  return {
    codes: loadValidated(customer, DISCOUNT_CODES_DIR, validateDiscountCode, "discount-codes"),
    stops: loadValidated(customer, DISCOUNT_CODE_STOPS_DIR, validateDiscountCodeStop, "discount-code-stops"),
  };
}

/** Credits already used: towards a paid checkout (its `discounts`) or for a free enrollment. */
export function usedCreditIds(customer: string): Set<string> {
  const out = new Set<string>(loadCreditEnrollments(customer).map((e) => e.creditId));
  for (const r of loadPaidUses(customer)) for (const id of r.discounts ?? []) if (id.startsWith("credit-")) out.add(id);
  return out;
}

/** Help-page questions (#98) of one offering and their status changes, as stored (not folded). */
export function loadQuestionRecords(customer: string, offering: string): { questions: Question[]; events: QuestionStatusEvent[] } {
  if (!isSafeSlug(offering)) return { questions: [], events: [] };
  const questions = loadValidated(customer, path.join(QUESTIONS_DIR, offering), validateQuestion, "questions").filter((q) => q.offering === offering);
  const events = loadValidated(customer, path.join(QUESTION_STATUS_DIR, offering), validateQuestionStatus, "question-status").filter((e) => e.offering === offering);
  return { questions, events };
}

/** Help-page questions (#98) of one offering, with their latest status, newest first. */
export function loadQuestions(customer: string, offering: string): QuestionWithStatus[] {
  const { questions, events } = loadQuestionRecords(customer, offering);
  return foldQuestions(questions, events);
}

/** Replies on one offering's Help questions (lib/replies.ts), as stored. */
export function loadQuestionReplies(customer: string, offering: string): Reply[] {
  if (!isSafeSlug(offering)) return [];
  return loadValidated(customer, path.join(QUESTION_REPLIES_DIR, offering), validateReply, "question-replies").filter((r) => r.scope === offering);
}

/** Replies on one site's contact messages (lib/replies.ts), as stored. */
export function loadContactReplies(customer: string, site: string): Reply[] {
  if (!isSafeSlug(site)) return [];
  return loadValidated(customer, path.join(CONTACT_REPLIES_DIR, site), validateReply, "contact-replies").filter((r) => r.scope === site);
}

/**
 * Site contact-form messages (lib/contact.ts) and their status changes, as stored: of one site, or
 * (with `offering`) those about one course, from any of the customer's sites.
 */
export function loadContactRecords(customer: string, filter: { site: string } | { offering: string }): { messages: ContactMessage[]; events: ContactStatusEvent[] } {
  const site = "site" in filter ? filter.site : undefined;
  const offering = "offering" in filter ? filter.offering : undefined;
  if (site !== undefined && !isSafeSlug(site)) return { messages: [], events: [] };
  if (offering !== undefined && !isSafeSlug(offering)) return { messages: [], events: [] };
  const sub = (dir: string) => (site ? path.join(dir, site) : dir);
  const messages = loadValidated(customer, sub(CONTACT_DIR), validateContactMessage, "contact").filter(
    (m) => (site ? m.site === site : true) && (offering ? m.offering === offering : true)
  );
  const events = loadValidated(customer, sub(CONTACT_STATUS_DIR), validateContactStatus, "contact-status").filter((e) => (site ? e.site === site : true));
  return { messages, events };
}

/**
 * Site contact-form messages (lib/contact.ts) with their latest status, newest first: of one site,
 * or (with `offering`) those about one course, from any of the customer's sites.
 */
export function loadContactMessages(customer: string, filter: { site: string } | { offering: string }): ContactWithStatus[] {
  const { messages, events } = loadContactRecords(customer, filter);
  return foldContactMessages(messages, events);
}

/** A name someone used while signed in, with their verified email. */
export type AccountName = { email: string; name: string };

function subscriberName(raw: unknown): { email: string; name?: string; at: string } {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (typeof o.email !== "string" || !EMAIL_RE.test(o.email.trim())) throw new Error("email is not an email address");
  const name = cleanName(o.name);
  return { email: o.email.trim(), ...(name ? { name } : {}), at: typeof o.subscribedAt === "string" ? o.subscribedAt : "" };
}

/**
 * Names of the customer's signed-in people, from the records that keep them (#400), the best one
 * last: what someone typed in a contact form while signed in, then the names on their accounts, each
 * by time. A name typed by someone signed out is never here: anyone can type anyone's email.
 */
export function loadAccountNames(customer: string): AccountName[] {
  type Named = { email: string; name?: string; at: string };
  const byTime = (list: Named[]) => list.sort((a, b) => a.at.localeCompare(b.at));
  const typed: Named[] = loadValidated(customer, CONTACT_DIR, validateContactMessage, "contact").filter((m) => m.verified);
  const accounts: Named[] = [
    ...loadValidated(customer, QUESTIONS_DIR, validateQuestion, "questions"),
    ...loadValidated(customer, SUBSCRIBERS_DIR, subscriberName, "subscribers"),
    ...loadCreditEnrollments(customer).map((e) => ({ email: e.email, name: e.name, at: e.enrolledAt })),
    ...loadCredits(customer).map((c) => ({ email: c.email, name: c.name, at: c.createdAt })),
  ];
  return [...byTime(typed), ...byTime(accounts)].flatMap((n) => {
    const name = cleanName(n.name);
    return name ? [{ email: n.email, name }] : [];
  });
}
