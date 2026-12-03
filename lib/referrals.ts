import { createHmac, timingSafeEqual } from "node:crypto";
import type { EnrollmentRecord, RefundRecord } from "@/lib/enrollment-records";

/**
 * Referral links (#24, phase 3: attribution). Any signed-in user can share `/p/<course>?ref=<code>`.
 * The code names their Clerk user, signed so it can't be made up for someone else. A visitor who
 * opens such a link keeps the code for 30 days in a cookie (the last link clicked wins); when they pay,
 * the enrollment record gets `referredBy: <referrer's user id>`, unless they referred themselves or
 * have been a student of this customer before. Rewards are worked out from these records later
 * (reports below); nothing is paid automatically.
 */
export const REF_COOKIE = "cp_ref";
export const REF_COOKIE_MAX_AGE = 30 * 24 * 3600;
/** The shape of a code, checkable without the secret (middleware): `<userId>.<16 chars>`. */
export const REF_CODE_RE = /^user_[A-Za-z0-9]{10,64}\.[A-Za-z0-9_-]{16}$/;
const USER_ID = /^user_[A-Za-z0-9]{10,64}$/;
/** Rewards are earned only after the refund window. */
export const REFERRAL_HOLD_DAYS = 14;

export function referralSecret(env: Record<string, string | undefined> = process.env): string | null {
  const own = env.REFERRAL_SECRET?.trim();
  if (own) return `own:${own}`;
  const clerk = env.CLERK_SECRET_KEY?.trim();
  return clerk ? `clerk:${clerk}` : null;
}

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
 * Who gets the credit for this purchase: the referrer, unless it's the buyer themselves (same account
 * or same email) or the buyer has been a student of this customer before (referrals bring new people).
 */
export function referralCredit(input: {
  referrerUserId: string | null;
  referrerEmail?: string | null;
  buyerUserId: string;
  buyerEmail: string;
  buyerWasStudent: boolean;
}): string | null {
  const { referrerUserId: ref } = input;
  if (!ref || ref === input.buyerUserId || input.buyerWasStudent) return null;
  if (input.referrerEmail && input.referrerEmail.trim().toLowerCase() === input.buyerEmail.trim().toLowerCase()) return null;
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
  /** Of `paid`: past the refund window, so a reward could be paid for them. */
  settled: number;
  settledAmountMinor: Record<string, number>;
};

/** Paid referrals per referrer and offering, newest referrer activity order not guaranteed (sorted by referrer, offering). */
export function referralReport(
  records: readonly (EnrollmentRecord & { refund?: RefundRecord })[],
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
    if (Date.parse(r.paidAt) + holdDays * 86_400_000 <= nowMs) {
      row.settled++;
      row.settledAmountMinor[cur] = (row.settledAmountMinor[cur] ?? 0) + (r.amount ?? 0);
    }
  }
  return [...rows.values()].sort((a, b) => a.referrer.localeCompare(b.referrer) || a.offering.localeCompare(b.offering));
}
