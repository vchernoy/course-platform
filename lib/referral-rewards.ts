/**
 * Referral rewards (#24), pure (no file or Stripe access; lib/referral-payouts.ts does that).
 *
 * The referrer of a paid purchase (`referredBy` on its enrollment record) earns the `rewards.referrer`
 * amount of config/referrals.yaml that applied on the day of that payment, at most what the buyer
 * paid. It is "holding" for `holdDays` (the refund window), then "due", until the owner pays it:
 * as cashback (a partial Stripe refund on a recent payment of the referrer's own), as a credit for a
 * later class (lib/credits.ts) or by hand. Each
 * payment is a write-once payout record, `config/referral-payouts/<referred checkout>.yaml`, so a
 * reward is paid once. A refunded purchase earns nothing ("void"); one refunded after its reward was
 * paid is flagged for the owner. A purchase within the referrer's own household earns nothing either
 * (lib/referral-household.ts); one found to be so after its reward was paid is only flagged.
 */
import type { EnrollmentRecord, RefundRecord } from "@/lib/enrollment-records";
import type { RateStep, RewardRules } from "@/lib/referral-settings";
import { isCreditId } from "@/lib/credits";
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
  /**
   * "credit": a credit for a later class (config/credits/<credit>.yaml) to the referrer's email.
   * "offset": nothing paid, the whole reward went against an earlier reward whose purchase was refunded.
   */
  method: "cashback" | "manual" | "offset" | "credit";
  /** Minor units taken off this reward for earlier rewards whose purchases were refunded after payout. */
  offset?: number;
  /** ISO time it was paid (or marked paid). */
  paidAt: string;
  /** With cashback: the referrer's own checkout that was partly refunded, and the Stripe refund. */
  cashback?: { stripeSession: string; refund: string };
  /** With credit: the id of the credit given (lib/credits.ts). */
  credit?: string;
  /**
   * With manual: the owner had already sent the money when the household check (lib/referral-household.ts)
   * refused, and confirmed it: "same" (one household) or "unchecked" (it couldn't be checked). Only a flag.
   */
  household?: "same" | "unchecked";
  source: "platform";
};

export const PAYOUT_METHODS: readonly ReferralPayout["method"][] = ["cashback", "manual", "offset", "credit"];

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
  if (!PAYOUT_METHODS.includes(out.method)) throw new Error('method must be "cashback", "manual", "offset" or "credit"');
  if (r.offset !== undefined) {
    if (!Number.isInteger(r.offset) || (r.offset as number) < 0) throw new Error("offset must be a whole number of minor units");
    if ((r.offset as number) > 0) out.offset = r.offset as number;
  }
  if (out.method === "offset" && (out.amount !== 0 || !out.offset)) throw new Error("method offset means amount 0 and an offset");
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
  if (out.method === "credit") {
    if (typeof r.credit !== "string" || !isCreditId(r.credit)) throw new Error("credit needs the id of the credit given");
    if (out.amount <= 0) throw new Error("a credit payout has an amount");
    out.credit = r.credit;
  } else if (r.credit !== undefined) {
    throw new Error("credit is only for method: credit");
  }
  if (r.household !== undefined) {
    if (out.method !== "manual") throw new Error("household is only for method: manual");
    if (r.household !== "same" && r.household !== "unchecked") throw new Error('household must be "same" or "unchecked"');
    out.household = r.household;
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
    ...(p.offset ? [`offset: ${p.offset}`] : []),
    `paidAt: "${p.paidAt}"`,
    ...(p.cashback ? ["cashback:", `  stripeSession: ${p.cashback.stripeSession}`, `  refund: ${p.cashback.refund}`] : []),
    ...(p.credit ? [`credit: ${p.credit}`] : []),
    ...(p.household ? [`household: ${p.household}`] : []),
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
  /** What this reward is worth (the rate on the payment day, at most what was paid). */
  earnedMinor: number;
  /** Taken off for earlier rewards whose purchases were refunded after payout (due and paid rows). */
  offsetMinor: number;
  /** What is (or was) paid: earned minus offset. */
  amountMinor: number;
  currency: string;
  status: RewardStatus;
  /**
   * When it is (or was) due: holdDays after the course starts, or after the payment for someone who
   * joined after the start. Null while the course has no start date: it waits for one.
   */
  dueAtMs: number | null;
  payout?: ReferralPayout;
  /** Paid, and the referred purchase was refunded afterwards: taken off the referrer's next rewards. */
  refundedAfterPayout: boolean;
  /**
   * The referrer and the buyer are in one household (lib/referral-household.ts): no reward ("void").
   * On a "paid" row only a flag: a reward already paid stays paid, nothing is taken back.
   */
  sameHousehold?: true;
  /** "holding" because the referred purchase has an open card dispute, whatever its due date. */
  disputed?: true;
};

type Rec = EnrollmentRecord & { refund?: RefundRecord; dispute?: unknown };

/** The reward a referred purchase earns, in minor units: the rate on its payment day, at most what was paid. */
export function rewardAmount(record: Pick<Rec, "paidAt" | "amount">, rules: RewardRules): number {
  const rate = rateAt(rules.referrer, Date.parse(record.paidAt));
  return Math.max(0, Math.min(rate, record.amount ?? rate));
}

/** A course start date (`startDate` in offering.yaml): a day (UTC midnight) or a full time. Null if missing or unreadable. */
export function courseStartMs(startDate: string | undefined): number | null {
  if (!startDate) return null;
  const s = startDate.trim();
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : /^\d{4}-\d{2}-\d{2}T/.test(s) ? Date.parse(s) : NaN;
  return Number.isNaN(ms) ? null : ms;
}

/** When a reward becomes due: holdDays after the later of the course start and the payment; null without a start. */
export function rewardDueAt(paidAtMs: number, courseStart: number | null, holdDays: number): number | null {
  if (courseStart === null) return null;
  return Math.max(courseStart, paidAtMs) + holdDays * 86_400_000;
}

/**
 * Every reward of a customer's referred purchases, oldest first. A reward paid and then refunded is
 * owed back: it is taken off the same referrer's next due rewards (same currency), oldest due first.
 */
export function referralRewards(
  records: readonly Rec[],
  payouts: ReadonlyMap<string, ReferralPayout>,
  rulesFor: (offering: string) => RewardRules,
  nowMs: number = Date.now(),
  /** The course's start (courseStartMs); omitted: counted from the payment (tests, old callers). */
  startMsFor: (offering: string) => number | null = () => 0,
  /** Whether a purchase was made within the referrer's household (lib/referral-household.ts householdPurchaseCheck). */
  withinHousehold: (record: Rec) => boolean = () => false
): RewardRow[] {
  const out: RewardRow[] = [];
  for (const r of records) {
    if (!r.referredBy) continue;
    const rules = rulesFor(r.offering);
    const payout = payouts.get(r.stripeSession);
    const earnedMinor = payout ? payout.amount + (payout.offset ?? 0) : rewardAmount(r, rules);
    if (!payout && earnedMinor <= 0) continue;
    const dueAtMs = rewardDueAt(Date.parse(r.paidAt), startMsFor(r.offering), rules.holdDays);
    // An unpaid reward of a refunded purchase is gone already: that reason is the one shown.
    const household = (payout || !r.refund) && withinHousehold(r);
    const status: RewardStatus = payout ? "paid" : r.refund || household ? "void" : r.dispute || dueAtMs === null || nowMs < dueAtMs ? "holding" : "due";
    out.push({
      referredSession: r.stripeSession,
      offering: r.offering,
      referrer: payout?.referrer ?? r.referredBy,
      referredPaidAt: r.paidAt,
      earnedMinor,
      offsetMinor: payout?.offset ?? 0,
      amountMinor: payout ? payout.amount : earnedMinor,
      currency: payout?.currency ?? (r.currency ?? "usd").toLowerCase(),
      status,
      dueAtMs,
      ...(payout ? { payout } : {}),
      refundedAfterPayout: Boolean(payout && r.refund),
      ...(household ? { sameHousehold: true as const } : {}),
      ...(status === "holding" && r.dispute ? { disputed: true as const } : {}),
    });
  }
  out.sort((a, b) => Date.parse(a.referredPaidAt) - Date.parse(b.referredPaidAt) || a.referredSession.localeCompare(b.referredSession));
  // What each referrer owes back: rewards paid for purchases refunded later, less what earlier
  // payouts already took off.
  const owed = new Map<string, number>();
  const key = (r: RewardRow) => `${r.referrer}|${r.currency}`;
  for (const r of out) {
    if (r.refundedAfterPayout) owed.set(key(r), (owed.get(key(r)) ?? 0) + r.earnedMinor);
    if (r.payout?.offset) owed.set(key(r), (owed.get(key(r)) ?? 0) - r.payout.offset);
  }
  const due = out.filter((r) => r.status === "due").sort((a, b) => (a.dueAtMs ?? 0) - (b.dueAtMs ?? 0) || a.referredSession.localeCompare(b.referredSession));
  for (const r of due) {
    const left = Math.max(0, owed.get(key(r)) ?? 0);
    const take = Math.min(left, r.earnedMinor);
    if (!take) continue;
    owed.set(key(r), left - take);
    r.offsetMinor = take;
    r.amountMinor = r.earnedMinor - take;
  }
  return out;
}

/**
 * An unpaid reward as marking it paid by hand records it, or null when it can't be marked (paid, in
 * its hold, refunded). One that ended because of the household rule had perhaps been paid by hand
 * before that was known: it gets the amount it had while it was due, with what the referrer owes back
 * taken off in the same order as above. `rows` are all the customer's rewards.
 */
export function rewardByHand(rows: readonly RewardRow[], row: RewardRow, nowMs: number = Date.now()): RewardRow | null {
  if (row.status === "due") return row;
  const dueAt = row.dueAtMs;
  if (row.status !== "void" || !row.sameHousehold || dueAt === null || nowMs < dueAt) return null;
  let owed = 0;
  for (const r of rows) {
    if (r.referrer !== row.referrer || r.currency !== row.currency) continue;
    if (r.refundedAfterPayout) owed += r.earnedMinor;
    if (r.payout?.offset) owed -= r.payout.offset;
    const before = (r.dueAtMs ?? 0) - dueAt || r.referredSession.localeCompare(row.referredSession);
    if (r.status === "due" && before < 0) owed -= r.offsetMinor;
  }
  const offsetMinor = Math.min(Math.max(0, owed), row.earnedMinor);
  return { ...row, offsetMinor, amountMinor: row.earnedMinor - offsetMinor };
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
 * What the referrer sees on their Share page, per currency: paid (cashback or by hand), paid as a
 * credit for their next class, due, and coming. Offsets (nothing paid) count as paid with amount 0.
 */
export function referrerRewardTotals(rows: readonly RewardRow[]): Record<"paid" | "credit" | "due" | "holding", Record<string, number>> {
  const t = { paid: {} as Record<string, number>, credit: {} as Record<string, number>, due: {} as Record<string, number>, holding: {} as Record<string, number> };
  for (const r of rows) {
    if (r.status === "void") continue;
    const k = r.status === "paid" && r.payout?.method === "credit" ? "credit" : r.status;
    t[k][r.currency] = (t[k][r.currency] ?? 0) + r.amountMinor;
  }
  return t;
}

/**
 * "$20 paid · $20 paid as credit for your next class · $40 due · $20 coming" (refunded purchases
 * earn nothing and aren't listed), with `money` formatting one amount per currency. A reward that
 * ended because the purchase was within one household gets a short reason, naming nobody.
 */
export function referrerRewardsText(rows: readonly RewardRow[], money: (byCurrency: Record<string, number>) => string): string {
  const t = referrerRewardTotals(rows);
  const has = (m: Record<string, number>) => Object.keys(m).length > 0;
  const household = rows.filter((r) => r.status === "void" && r.sameHousehold).length;
  const parts = [
    has(t.paid) ? `${money(t.paid)} paid` : "",
    has(t.credit) ? `${money(t.credit)} paid as credit for your next class` : "",
    has(t.due) ? `${money(t.due)} due` : "",
    has(t.holding) ? `${money(t.holding)} coming` : "",
    household ? `no reward for ${household === 1 ? "a purchase" : `${household} purchases`} within one household` : "",
  ].filter(Boolean);
  return parts.join(" · ") || "—";
}

/**
 * The referrer's own payments a cashback could go onto, newest first: platform checkouts in the same
 * currency, not refunded or in an open dispute, paid within `cashbackDays`. (Older payments, and payments made outside the
 * platform, are paid by hand.)
 */
export function cashbackCandidates(records: readonly Rec[], referrer: string, currency: string, cashbackDays: number, nowMs: number = Date.now()): Rec[] {
  if (cashbackDays <= 0) return [];
  return records
    .filter(
      (r) =>
        r.userId === referrer &&
        !r.refund &&
        !r.dispute &&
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
