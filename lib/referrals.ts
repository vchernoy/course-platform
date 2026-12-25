import { createHmac, timingSafeEqual } from "node:crypto";
import type { EnrollmentRecord, RefundRecord } from "@/lib/enrollment-records";
import { REF_CODE_RE } from "@/lib/referral-attribution";

/**
 * Referral links (#24). A user who may share (config/referrals.yaml, lib/referral-settings.ts) gets
 * `/p/<course>?ref=<code>` (or the course's sales page on a site, lib/referral-sales-page.ts). The
 * code names their Clerk user, signed so it can't be made up for someone else. Clicks are kept per course (lib/referral-attribution.ts), first in a cookie, then in
 * the visitor's profile; at checkout the counting click (first or last, within the window) gives
 * the enrollment record `referredBy: <referrer's user id>`, unless the buyer referred themselves or
 * isn't a new buyer. Rewards are worked out from these records (lib/referral-rewards.ts) and paid
 * only when the owner clicks (lib/referral-payouts.ts).
 */
export { REF_CODE_RE, REF_COOKIE, referralSecret } from "@/lib/referral-attribution";
const USER_ID = /^user_[A-Za-z0-9]{10,64}$/;
/** The default hold (rewards.holdDays): rewards are earned only after the refund window. */
export const REFERRAL_HOLD_DAYS = 14;

function sig(secret: string, userId: string): string {
  return createHmac("sha256", `course-platform referral v1:${secret}`).update(userId).digest("base64url").slice(0, 16);
}

export function referralCode(secret: string, userId: string): string | null {
  return USER_ID.test(userId) ? `${userId}.${sig(secret, userId)}` : null;
}

/** The referrer's Clerk user id, or null for anything that isn't a code we made. */
export function verifyReferralCode(secret: string | null, code: string | undefined): string | null {
  if (!secret || !code || !REF_CODE_RE.test(code)) return null;
  const [userId, got] = code.split(".") as [string, string];
  const want = sig(secret, userId);
  return timingSafeEqual(Buffer.from(got), Buffer.from(want)) ? userId : null;
}

/**
 * One mailbox, however it is spelled: lowercased, `+tag` dropped from the local part, and for Gmail
 * (googlemail.com is gmail.com) the dots too. Only for telling the referrer and the buyer apart;
 * access and everything else keep the address as given.
 */
export function canonicalEmailForReferral(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at <= 0) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus >= 0) local = local.slice(0, plus);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

/**
 * Who gets the credit for this purchase: the referrer, unless it's the buyer themselves (same account
 * or a shared mailbox: any of the referrer's addresses is, by canonicalEmailForReferral, any of the
 * buyer's) or the buyer has been a student of this customer before (referrals bring new people).
 */
export function referralCredit(input: {
  referrerUserId: string | null;
  referrerEmail?: string | null;
  /** All of the referrer's addresses (primary and every verified one), not only the primary. */
  referrerEmails?: readonly string[];
  buyerUserId: string;
  buyerEmail: string;
  /** The buyer's other verified addresses, besides the checkout email. */
  buyerEmails?: readonly string[];
  buyerWasStudent: boolean;
}): string | null {
  const { referrerUserId: ref } = input;
  if (!ref || ref === input.buyerUserId || input.buyerWasStudent) return null;
  const canon = (list: readonly (string | null | undefined)[]) => new Set(list.filter((e): e is string => Boolean(e?.trim())).map(canonicalEmailForReferral));
  const referrer = canon([input.referrerEmail, ...(input.referrerEmails ?? [])]);
  for (const e of canon([input.buyerEmail, ...(input.buyerEmails ?? [])])) if (referrer.has(e)) return null;
  return ref;
}

export type ReferralRow = {
  referrer: string;
  offering: string;
  /** Paid referrals that weren't refunded. */
  paid: number;
  refunded: number;
  /** What the referred buyers paid (not refunded), by currency, in minor units. */
  amountMinor: Record<string, number>;
  /** Of `paid`: past the refund window and with no open dispute, so a reward could be paid for them. */
  settled: number;
  settledAmountMinor: Record<string, number>;
};

/** Paid referrals per referrer and offering, newest referrer activity order not guaranteed (sorted by referrer, offering). */
export function referralReport(
  records: readonly (EnrollmentRecord & { refund?: RefundRecord; dispute?: unknown })[],
  nowMs: number = Date.now(),
  holdDays = REFERRAL_HOLD_DAYS
): ReferralRow[] {
  const rows = new Map<string, ReferralRow>();
  for (const r of records) {
    if (!r.referredBy) continue;
    const key = `${r.referredBy}|${r.offering}`;
    let row = rows.get(key);
    if (!row) rows.set(key, (row = { referrer: r.referredBy, offering: r.offering, paid: 0, refunded: 0, amountMinor: {}, settled: 0, settledAmountMinor: {} }));
    if (r.refund) {
      row.refunded++;
      continue;
    }
    const cur = (r.currency ?? "usd").toLowerCase();
    row.paid++;
    row.amountMinor[cur] = (row.amountMinor[cur] ?? 0) + (r.amount ?? 0);
    if (!r.dispute && Date.parse(r.paidAt) + holdDays * 86_400_000 <= nowMs) {
      row.settled++;
      row.settledAmountMinor[cur] = (row.settledAmountMinor[cur] ?? 0) + (r.amount ?? 0);
    }
  }
  return [...rows.values()].sort((a, b) => a.referrer.localeCompare(b.referrer) || a.offering.localeCompare(b.offering));
}
