/**
 * Referral rewards (#24), pure (no file or Stripe access; lib/referral-payouts.ts does that).
 *
 * The referrer of a paid purchase (`referredBy` on its enrollment record) earns the `rewards.referrer`
 * amount of config/referrals.yaml that applied on the day of that payment, at most what the buyer
 * paid. It is "holding" for `holdDays` (the refund window), then "due", until the owner pays it:
 * as cashback (a partial Stripe refund on a recent payment of the referrer's own) or by hand. Each
 * payment is a write-once payout record, `config/referral-payouts/<referred checkout>.yaml`, so a
 * reward is paid once. A refunded purchase earns nothing ("void"); one refunded after its reward was
 * paid is flagged for the owner.
 */
import type { EnrollmentRecord, RefundRecord } from "@/lib/enrollment-records";
import type { RateStep, RewardRules } from "@/lib/referral-settings";
import { isSafeSlug } from "@/lib/slug";

export const REFERRAL_PAYOUTS_DIR = "config/referral-payouts";
/** The id of the referred buyer's discount in quotes and enrollment records (reserved in discounts.yaml). */
export const REFERRAL_DISCOUNT_ID = "referral";
/** A cashback never takes a payment of the referrer's below this (minor units): it stays a payment, never a full refund. */
export const CASHBACK_KEEP_MINOR = 100;
/** `metadata.kind` of a cashback refund; the webhook never treats one as a refund of the course. */
export const REWARD_REFUND_KIND = "referral_reward";

const SESSION_RE = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
const USER_ID = /^user_[A-Za-z0-9]{10,64}$/;
const REFUND_RE = /^re_[A-Za-z0-9]{10,200}$/;

/** A paid reward. No personal data: user ids and Stripe ids only. */
export type ReferralPayout = {
  /** The referred purchase this reward is for. */
  referredSession: string;
  offering: string;
  /** Clerk user id of the referrer. */
  referrer: string;
  /** Minor units, in `currency`. */
  amount: number;
  currency: string;
  method: "cashback" | "manual";
  /** ISO time it was paid (or marked paid). */
  paidAt: string;
  /** With cashback: the referrer's own checkout that was partly refunded, and the Stripe refund. */
  cashback?: { stripeSession: string; refund: string };
  source: "platform";
};

export function referralPayoutPath(referredSession: string): string {
  if (!SESSION_RE.test(referredSession)) throw new Error(`unexpected checkout session id ${JSON.stringify(referredSession)}`);
  return `${REFERRAL_PAYOUTS_DIR}/${referredSession}.yaml`;
}

export function validateReferralPayout(raw: unknown): ReferralPayout {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("payout must be a mapping");
  const r = raw as Record<string, unknown>;
  const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string).trim() : "");
  const out: ReferralPayout = {
    referredSession: s("referredSession"),
    offering: s("offering"),
    referrer: s("referrer"),
    amount: r.amount as number,
    currency: s("currency"),
    method: r.method as ReferralPayout["method"],
    paidAt: r.paidAt instanceof Date ? r.paidAt.toISOString() : s("paidAt"),
    source: "platform",
  };
  if (!SESSION_RE.test(out.referredSession)) throw new Error("referredSession must be a Stripe checkout session id");
  if (!isSafeSlug(out.offering)) throw new Error("offering must be an offering slug");
  if (!USER_ID.test(out.referrer)) throw new Error("referrer must be a user id");
  if (!Number.isInteger(out.amount) || out.amount < 0) throw new Error("amount must be a whole number of minor units");
  if (!/^[a-z]{3}$/.test(out.currency)) throw new Error("currency must be a 3-letter code");
  if (out.method !== "cashback" && out.method !== "manual") throw new Error('method must be "cashback" or "manual"');
  if (Number.isNaN(Date.parse(out.paidAt))) throw new Error("paidAt must be a timestamp");
  if (r.source !== "platform") throw new Error('source must be "platform"');
  if (out.method === "cashback") {
    const c = r.cashback as Record<string, unknown> | undefined;
    const stripeSession = typeof c?.stripeSession === "string" ? c.stripeSession : "";
    const refund = typeof c?.refund === "string" ? c.refund : "";
    if (!SESSION_RE.test(stripeSession) || !REFUND_RE.test(refund)) throw new Error("cashback needs stripeSession and refund ids");
    out.cashback = { stripeSession, refund };
  } else if (r.cashback !== undefined) {
    throw new Error("cashback is only for method: cashback");
  }
  return out;
}

export function serializeReferralPayout(p: ReferralPayout): string {
  const yaml = [
    "# Written by the course platform when a referral reward was paid. Delete it only if the payment was undone.",
    `referredSession: ${p.referredSession}`,
    `offering: ${JSON.stringify(p.offering)}`,
    `referrer: ${p.referrer}`,
    `amount: ${p.amount}`,
    `currency: ${p.currency}`,
    `method: ${p.method}`,
    `paidAt: "${p.paidAt}"`,
    ...(p.cashback ? ["cashback:", `  stripeSession: ${p.cashback.stripeSession}`, `  refund: ${p.cashback.refund}`] : []),
    "source: platform",
  ];
  return `${yaml.join("\n")}\n`;
}

/** The amount (minor units) that applies at this time: the latest step from on or before it; 0 before the first. */
export function rateAt(steps: readonly RateStep[], atMs: number): number {
  let amount = 0;
  for (const s of steps) if (s.fromMs <= atMs) amount = s.amountMinor;
  return amount;
}

/** The amount that applies now. */
export function rateNow(steps: readonly RateStep[]): number {
  return rateAt(steps, Date.now());
}

export type RewardStatus = "holding" | "due" | "paid" | "void";

export type RewardRow = {
  referredSession: string;
  offering: string;
  referrer: string;
  referredPaidAt: string;
  amountMinor: number;
  currency: string;
  status: RewardStatus;
  /** When it is (or was) due: the referred payment plus holdDays. */
  dueAtMs: number;
  payout?: ReferralPayout;
  /** Paid, and the referred purchase was refunded afterwards: the owner decides what to do. */
  refundedAfterPayout: boolean;
};

type Rec = EnrollmentRecord & { refund?: RefundRecord };

/** The reward a referred purchase earns, in minor units: the rate on its payment day, at most what was paid. */
export function rewardAmount(record: Pick<Rec, "paidAt" | "amount">, rules: RewardRules): number {
  const rate = rateAt(rules.referrer, Date.parse(record.paidAt));
  return Math.max(0, Math.min(rate, record.amount ?? rate));
}

/** Every reward of a customer's referred purchases, oldest first. */
export function referralRewards(
  records: readonly Rec[],
  payouts: ReadonlyMap<string, ReferralPayout>,
  rulesFor: (offering: string) => RewardRules,
  nowMs: number = Date.now()
): RewardRow[] {
  const out: RewardRow[] = [];
  for (const r of records) {
    if (!r.referredBy) continue;
    const rules = rulesFor(r.offering);
    const payout = payouts.get(r.stripeSession);
    const amountMinor = payout ? payout.amount : rewardAmount(r, rules);
    if (!payout && amountMinor <= 0) continue;
    const dueAtMs = Date.parse(r.paidAt) + rules.holdDays * 86_400_000;
    const status: RewardStatus = payout ? "paid" : r.refund ? "void" : nowMs < dueAtMs ? "holding" : "due";
    out.push({
      referredSession: r.stripeSession,
      offering: r.offering,
      referrer: payout?.referrer ?? r.referredBy,
      referredPaidAt: r.paidAt,
      amountMinor,
      currency: payout?.currency ?? (r.currency ?? "usd").toLowerCase(),
      status,
      dueAtMs,
      ...(payout ? { payout } : {}),
      refundedAfterPayout: Boolean(payout && r.refund),
    });
  }
  return out.sort((a, b) => Date.parse(a.referredPaidAt) - Date.parse(b.referredPaidAt) || a.referredSession.localeCompare(b.referredSession));
}

/** Totals per status and currency, e.g. for the referrer's dashboard. */
export function rewardTotals(rows: readonly RewardRow[]): Record<Exclude<RewardStatus, "void">, Record<string, number>> {
  const t = { holding: {} as Record<string, number>, due: {} as Record<string, number>, paid: {} as Record<string, number> };
  for (const r of rows) {
    if (r.status === "void") continue;
    t[r.status][r.currency] = (t[r.status][r.currency] ?? 0) + r.amountMinor;
  }
  return t;
}

/**
 * The referrer's own payments a cashback could go onto, newest first: platform checkouts in the same
 * currency, not refunded, paid within `cashbackDays`. (Older payments, and payments made outside the
 * platform, are paid by hand.)
 */
export function cashbackCandidates(records: readonly Rec[], referrer: string, currency: string, cashbackDays: number, nowMs: number = Date.now()): Rec[] {
  if (cashbackDays <= 0) return [];
  return records
    .filter(
      (r) =>
        r.userId === referrer &&
        !r.refund &&
        (r.amount ?? 0) > CASHBACK_KEEP_MINOR &&
        (r.currency ?? "usd").toLowerCase() === currency &&
        nowMs - Date.parse(r.paidAt) <= cashbackDays * 86_400_000
    )
    .sort((a, b) => Date.parse(b.paidAt) - Date.parse(a.paidAt));
}

/** How much of a payment can still go back as cashback, keeping it a payment (never a full refund). */
export function cashbackRoom(chargedMinor: number, refundedMinor: number): number {
  return Math.max(0, chargedMinor - refundedMinor - CASHBACK_KEEP_MINOR);
}
