/**
 * Paying referral rewards (#24). Server-only; started by the owner from the admin referrals page
 * (lib/referral-reward-actions.ts), never automatically.
 *
 * Cashback is a partial Stripe refund on a recent payment of the referrer's own, tagged
 * `metadata.kind = referral_reward` with the referred checkout id, so it is found again instead of
 * being paid twice: before paying, the payout record is looked up in the enrollments source itself
 * (not the deployed copy) and the referrer's payments are searched for a refund of this reward; the
 * refund also carries an idempotency key. The webhook ignores partial refunds, and a cashback always
 * leaves part of the payment (CASHBACK_KEEP_MINOR), so the referrer keeps their access.
 *
 * A credit for a later class is the credits feature's own record (lib/credits.ts) for the referrer's
 * email, with an id derived from the referred checkout (rewardCreditId): it is written first, then the
 * payout record, so a credit whose record wasn't written is found again (by every kind of payout)
 * and only recorded, never given twice or paid again as cashback.
 *
 * Every payout then asks whether the referrer and the buyer are in one household
 * (lib/referral-household.ts), by their verified addresses in Clerk too: such a referral earns no
 * reward, and when Clerk doesn't answer nothing is paid. What was already sent is recorded first.
 * Money the owner sent by hand can't be found that way, so there the owner may confirm that it was
 * sent; it is then recorded, flagged (markRewardPaidManually).
 */
import { createHash } from "node:crypto";
import type Stripe from "stripe";
import { clerkClient } from "@clerk/nextjs/server";
import { accountName } from "@/lib/account-name";
import { loadAllEnrollmentRecords, loadHouseholdEvents, loadReferralPayouts } from "@/lib/enrollment-records";
import { creditInSource, referralPayoutRecorded, writeCredit, writeReferralPayout } from "@/lib/enrollment-writer";
import type { Credit } from "@/lib/credits";
import { loadReferralSettings } from "@/lib/referral-profile";
import { rewardsFor, type ReferralSettings } from "@/lib/referral-settings";
import { cashbackCandidates, cashbackRoom, courseStartMs, referralRewards, rewardByHand, REWARD_REFUND_KIND, type ReferralPayout, type RewardRow } from "@/lib/referral-rewards";
import { paymentLock, type PaymentLock } from "@/lib/referral-stats";
import { stripeClient } from "@/lib/stripe";
import { platformCheckoutMetadata } from "@/lib/checkout";
import { listOfferingSlugs, loadOffering } from "@/lib/offerings";
import { canAdminGiveCredit, canAdminSeeEnrollments } from "@/lib/admin-auth";
import { customerOfOffering } from "@/lib/content-roots";
import { accountEmails, verifiedAccountEmail } from "@/lib/verified-email";
import { buyerPaymentEmails, householdPurchaseCheck, paymentEmails, referralHouseholds, sameHousehold, type HouseholdEmails } from "@/lib/referral-household";

export { REWARD_REFUND_KIND } from "@/lib/referral-rewards";

/** Every reward of the customer (deployed records), with the settings they were worked out with. */
export function loadReferralRewards(customer: string, nowMs: number = Date.now(), settings: ReferralSettings = loadReferralSettings(customer)): RewardRow[] {
  const records = loadAllEnrollmentRecords(customer);
  const withinHousehold = householdPurchaseCheck(records, referralHouseholds(loadHouseholdEvents(customer), records));
  return referralRewards(records, loadReferralPayouts(customer), (o) => rewardsFor(settings, o), nowMs, offeringStartMs, withinHousehold);
}

/** The course's start (offering.yaml `startDate`), or null: rewards wait for it. */
export function offeringStartMs(offering: string): number | null {
  try {
    return courseStartMs(loadOffering(offering).startDate);
  } catch {
    return null;
  }
}

export type PayResult =
  | { result: "paid"; method: "cashback" | "manual" | "offset" | "credit" }
  | { result: "already-paid" }
  /** A cashback refund Stripe hasn't finished: nothing is recorded until it succeeds; try again later. */
  | { result: "pending" }
  | { result: "not-due" }
  | { result: "no-cashback"; reason: string }
  /** `noAddress`: only because no address is left to check for a shared household (a deleted account). */
  | { result: "unavailable"; reason: string; noAddress?: true }
  /** By hand, confirmed as already sent: the reward isn't the confirmed amount (any more). Nothing is recorded. */
  | { result: "amount-changed" }
  /** The referrer and the buyer are in one household (lib/referral-household.ts): no reward. */
  | { result: "same-household" }
  /** Clerk didn't answer, so whether they are in one household isn't known: nothing is paid; try again. */
  | { result: "household-unchecked" }
  /** No lock shared by the server instances (Upstash Redis): two cashbacks could both be sent. Nothing is paid. */
  | { result: "no-lock" };

type Referrer = { email: string; name?: string };
type StripeLike = Pick<Stripe, "checkout" | "paymentIntents" | "refunds" | "disputes">;
type Deps = {
  stripe?: StripeLike | null;
  nowMs?: number;
  write?: typeof writeReferralPayout;
  recorded?: typeof referralPayoutRecorded;
  rewards?: RewardRow[];
  records?: ReturnType<typeof loadAllEnrollmentRecords>;
  settings?: ReferralSettings;
  /** Runs `fn` while holding a lock on one payment, shared by all server instances; "busy" if taken. Null: none (no Redis). */
  lock?: PaymentLock | null;
  /** Whether the acting admin may see this offering's payments (payRewardAsCashback: canAdminSeeEnrollments). */
  canSee?: (offering: string) => boolean;
  /** The credit given for a reward, as it is in the enrollments source now (creditInSource), or null. */
  readCredit?: (customer: string, creditId: string) => Promise<Credit | null>;
  writeCredit?: typeof writeCredit;
  /** The referrer's verified email, the one a credit belongs to, and their name if known (clerkReferrer); null without one. */
  referrerEmail?: (userId: string) => Promise<string | Referrer | null>;
  /** The courses a reward credit is for: "all" or the ones the acting admin owns (payRewardAsCredit). */
  creditOfferings?: (offering: string) => "all" | string[];
  /** The customer's households (referralHouseholds of the deployed events). */
  households?: readonly HouseholdEmails[];
  /** An account's verified addresses now (clerkVerifiedEmails); throws when they can't be read. */
  verifiedEmails?: (userId: string) => Promise<string[]>;
};

/**
 * The id of the credit a reward is paid as, derived from the referred checkout: one reward, one
 * credit, however often paying is tried.
 */
export function rewardCreditId(referredSession: string): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const digest = createHash("sha256").update(`course-platform referral reward credit v1:${referredSession}`).digest();
  let s = "";
  for (let i = 0; i < 12; i++) s += chars[digest[i]! % chars.length];
  return `credit-${s}`;
}

type Candidate = { stripeSession: string; offering: string; paymentIntent: string; room: number; recent: boolean; refunds: Stripe.Refund[] };

/** Every refund of a payment, following Stripe's pages (newest first). */
async function allRefunds(stripe: StripeLike, paymentIntent: string): Promise<Stripe.Refund[]> {
  return stripe.refunds.list({ payment_intent: paymentIntent, limit: 100 }).autoPagingToArray({ limit: 10_000 });
}

const isCashback = (r: Pick<Stripe.Refund, "metadata">) => r.metadata?.kind === REWARD_REFUND_KIND;
const live = (r: Pick<Stripe.Refund, "status">) => r.status !== "failed" && r.status !== "canceled";

/**
 * The checkout a record names, only if Stripe says it is this customer's own platform checkout for
 * that course (and user): record files are the customer's, so a forged one could otherwise name
 * another customer's payment, and Stripe is one account for all customers.
 */
async function ownSession(stripe: StripeLike, customer: string, sessionId: string, expect: { offering: string; userId?: string; referredBy?: string }) {
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  const meta = platformCheckoutMetadata(session);
  if (!meta || meta.customer !== customer || meta.offering !== expect.offering) return null;
  if (expect.userId !== undefined && meta.userId !== expect.userId) return null;
  if (expect.referredBy !== undefined && meta.referredBy !== expect.referredBy) return null;
  return session;
}

async function candidatePayments(stripe: StripeLike, customer: string, records: ReturnType<typeof loadAllEnrollmentRecords>, row: RewardRow, cashbackDays: number, nowMs: number): Promise<Candidate[]> {
  const out: Candidate[] = [];
  // Every platform payment of the referrer's is searched for an earlier cashback of this reward,
  // refunded and old ones too; only the eligible ones (recent, not refunded) take a new one.
  const eligible = new Set(cashbackCandidates(records, row.referrer, row.currency, cashbackDays, nowMs).map((r) => r.stripeSession));
  const mine = records
    .filter((r) => r.userId === row.referrer && (r.currency ?? "usd").toLowerCase() === row.currency)
    .sort((x, y) => Date.parse(y.paidAt) - Date.parse(x.paidAt));
  for (const r of mine) {
    const session = await ownSession(stripe, customer, r.stripeSession, { offering: r.offering, userId: row.referrer });
    const pi = typeof session?.payment_intent === "string" ? session.payment_intent : session?.payment_intent?.id;
    if (!pi) continue;
    const charge = await liveCharge(stripe, pi);
    if (!charge) continue;
    const refunds = await allRefunds(stripe, pi);
    const room = charge.refunded || charge.currency !== row.currency ? 0 : cashbackRoom(charge.amount, charge.amount_refunded);
    out.push({ stripeSession: r.stripeSession, offering: r.offering, paymentIntent: pi, room, recent: eligible.has(r.stripeSession), refunds });
  }
  return out;
}

async function liveCharge(stripe: StripeLike, paymentIntent: string): Promise<Stripe.Charge | null> {
  const intent = await stripe.paymentIntents.retrieve(paymentIntent, { expand: ["latest_charge"] });
  return intent.latest_charge && typeof intent.latest_charge === "object" ? intent.latest_charge : null;
}

/** The key can't read disputes (a permission of its own, which nothing else here needs). */
class DisputesUnreadable extends Error {}

/**
 * Whether every dispute of a payment ended without taking the money: won, or closed before it became a
 * dispute. Asked of Stripe, not of our records: an event that never reached us is missing there.
 */
async function disputesOver(stripe: StripeLike, paymentIntent: string): Promise<boolean> {
  const disputes = await stripe.disputes
    .list({ payment_intent: paymentIntent, limit: 100 })
    .autoPagingToArray({ limit: 1000 })
    .catch((e: unknown) => {
      throw (e as { type?: string })?.type === "StripePermissionError" ? new DisputesUnreadable() : e;
    });
  return disputes.length > 0 && disputes.every((d) => d.status === "won" || d.status === "prevented" || d.status === "warning_closed");
}

/**
 * Whether the referred purchase is still paid, asked of Stripe now: a refund made since the last
 * deploy isn't in the deployed records yet. Any refund of it (also partial) holds the reward, except
 * the buyer's own referral cashbacks (they referred someone too): those aren't refunds of the course.
 * Stripe marks a charge as disputed for good, so after a dispute its disputes are asked for, too.
 */
async function referredStillPaid(stripe: StripeLike, customer: string, row: RewardRow): Promise<boolean> {
  // The referral is Stripe's too: this customer's checkout of this course, made with this referrer.
  const session = await ownSession(stripe, customer, row.referredSession, { offering: row.offering, referredBy: row.referrer });
  const pi = typeof session?.payment_intent === "string" ? session.payment_intent : session?.payment_intent?.id;
  if (!pi) return false;
  const charge = await liveCharge(stripe, pi);
  if (!charge || !charge.paid) return false;
  if (charge.disputed && !(await disputesOver(stripe, pi))) return false;
  if (charge.amount_refunded === 0) return true;
  return !(await allRefunds(stripe, pi)).some((r) => live(r) && !isCashback(r));
}

/**
 * Cashbacks already made for this reward (found on the referrer's payments): a succeeded one, one
 * Stripe is still processing, and how many failed (each retry gets a new idempotency key).
 */
function existingCashback(cands: readonly Candidate[], referredSession: string) {
  let succeeded: { stripeSession: string; refund: Stripe.Refund } | null = null;
  let pending = false;
  let failed = 0;
  for (const c of cands) {
    for (const x of c.refunds) {
      if (!isCashback(x) || x.metadata?.referred_session !== referredSession) continue;
      if (x.status === "succeeded") succeeded ??= { stripeSession: c.stripeSession, refund: x };
      else if (x.status === "failed" || x.status === "canceled") failed++;
      else pending = true;
    }
  }
  return { succeeded, pending, failed };
}

/** The payout of a cashback found on Stripe: the amount sent and the offset applied then, not today's numbers. */
function recoveredPayout(row: RewardRow, done: { stripeSession: string; refund: Stripe.Refund }, paidAtMs: number): ReferralPayout {
  const offset = Number(done.refund.metadata?.offset);
  const p = payoutOf(row, paidAtMs, "cashback", { stripeSession: done.stripeSession, refund: done.refund.id });
  p.amount = done.refund.amount;
  if (Number.isInteger(offset) && offset > 0) p.offset = offset;
  else delete p.offset;
  return p;
}

/** An account's verified addresses in Clerk; none for a deleted account. Throws when Clerk doesn't answer. */
async function clerkVerifiedEmails(userId: string): Promise<string[]> {
  try {
    return accountEmails(await (await clerkClient()).users.getUser(userId));
  } catch (e) {
    if ((e as { status?: unknown } | null)?.status === 404) return [];
    throw e;
  }
}

/**
 * Why this reward isn't paid because of the household rule, or null when it may be: the addresses on
 * both people's payments and their verified ones in Clerk now, so a second address, or a referrer who
 * never paid here, is found too. A customer with no approved household member has nothing to compare,
 * so Clerk isn't asked.
 */
async function householdRefusal(customer: string, row: RewardRow, records: ReturnType<typeof loadAllEnrollmentRecords>, deps: Deps): Promise<PayResult | null> {
  const households = deps.households ?? referralHouseholds(loadHouseholdEvents(customer), records);
  if (!households.length) return null;
  const purchase = records.find((r) => r.stripeSession === row.referredSession);
  const verified = deps.verifiedEmails ?? clerkVerifiedEmails;
  let referrerEmails: string[];
  let buyerEmails: string[];
  try {
    [referrerEmails, buyerEmails] = await Promise.all([verified(row.referrer), purchase?.userId ? verified(purchase.userId) : []]);
  } catch (e) {
    console.error(`[referral-rewards] household check: Clerk didn't answer (${e instanceof Error ? e.message : String(e)})`);
    return { result: "household-unchecked" };
  }
  referrerEmails = [...referrerEmails, ...paymentEmails(records, row.referrer)];
  if (purchase) buyerEmails = [...buyerEmails, ...buyerPaymentEmails(records, purchase)];
  // No known address to compare (a deleted account that never paid here): not paid either.
  if (!referrerEmails.length || !buyerEmails.length) return { result: "unavailable", reason: "no address is left to check for a shared household", noAddress: true };
  return sameHousehold(referrerEmails, buyerEmails, households) ? { result: "same-household" } : null;
}

async function recordOffset(customer: string, row: RewardRow, nowMs: number, write: typeof writeReferralPayout): Promise<PayResult> {
  const written = await write(customer, payoutOf(row, nowMs, "offset"));
  return written === "created" ? { result: "paid", method: "offset" } : { result: "already-paid" };
}

function payoutOf(row: RewardRow, nowMs: number, method: ReferralPayout["method"], cashback?: ReferralPayout["cashback"]): ReferralPayout {
  return {
    referredSession: row.referredSession,
    offering: row.offering,
    referrer: row.referrer,
    amount: row.amountMinor,
    currency: row.currency,
    method,
    ...(row.offsetMinor > 0 ? { offset: row.offsetMinor } : {}),
    paidAt: new Date(nowMs).toISOString(),
    ...(cashback ? { cashback } : {}),
    source: "platform",
  };
}

async function context(customer: string, referredSession: string, deps: Deps) {
  const nowMs = deps.nowMs ?? Date.now();
  const settings = deps.settings ?? loadReferralSettings(customer);
  const rows = deps.rewards ?? loadReferralRewards(customer, nowMs, settings);
  const row = rows.find((r) => r.referredSession === referredSession) ?? null;
  return {
    nowMs,
    settings,
    rows,
    row,
    records: deps.records ?? loadAllEnrollmentRecords(customer),
    write: deps.write ?? writeReferralPayout,
    recorded: deps.recorded ?? referralPayoutRecorded,
    readCredit: deps.readCredit ?? ((c: string, id: string) => creditInSource(c, id)),
  };
}

/** The payout of a credit already given for this reward: what it was worth then, not today's offset. */
function creditPayout(row: RewardRow, credit: Credit): ReferralPayout {
  const amount = credit.amount ?? row.amountMinor;
  const offset = row.earnedMinor - amount;
  return {
    referredSession: row.referredSession,
    offering: row.offering,
    referrer: row.referrer,
    amount,
    currency: credit.currency ?? row.currency,
    method: "credit",
    ...(offset > 0 ? { offset } : {}),
    paidAt: credit.createdAt,
    credit: credit.id,
    source: "platform",
  };
}

/**
 * A credit given for this reward whose payout record isn't there (not written, or not deployed yet):
 * records it, so the reward counts as paid and no other kind of payout goes out for it.
 */
async function recoverCredit(customer: string, row: RewardRow, readCredit: NonNullable<Deps["readCredit"]>, write: typeof writeReferralPayout): Promise<PayResult | null> {
  const credit = await readCredit(customer, rewardCreditId(row.referredSession));
  if (!credit) return null;
  await write(customer, creditPayout(row, credit));
  return { result: "already-paid" };
}

/**
 * Pays one due reward as cashback, onto the newest of the referrer's payments with room for all of it,
 * among the courses whose payments `adminEmail` may see (an owner of one course can't refund a payment
 * of another). Sending new money needs a shared lock (Upstash Redis), or two payouts at once could
 * both pay: without one that step returns "no-lock". Recording a cashback Stripe already made, a
 * pending one, or an offset (nothing sent) work without it.
 */
export function payRewardAsCashback(customer: string, referredSession: string, adminEmail: string | undefined, deps: Deps = {}): Promise<PayResult> {
  const lock = deps.lock === undefined ? paymentLock() : deps.lock;
  const d: Deps = { ...deps, lock, canSee: deps.canSee ?? ((offering) => canAdminSeeEnrollments(adminEmail, offering)) };
  return oneAtATime(referredSession, d, () => cashbackInner(customer, referredSession, d));
}

/**
 * Paying one reward (cashback or by hand) runs under a lock on that reward, shared by all server
 * instances, so the "already paid?" checks and the payment can't interleave with another payout of it.
 */
async function oneAtATime(referredSession: string, deps: Deps, fn: () => Promise<PayResult>): Promise<PayResult> {
  const run = () =>
    fn().catch((e: unknown) => {
      // Every payout checks Stripe first (is the referred purchase still paid? any earlier cashback?):
      // the restricted key needs read access for that, also for paying by hand (docs/discounts.md).
      if (e instanceof DisputesUnreadable) return { result: "unavailable" as const, reason: "the referred purchase was disputed, and the Stripe key needs read access to disputes to check that it was won" };
      if ((e as { type?: string })?.type === "StripePermissionError") return { result: "unavailable" as const, reason: "the Stripe key needs read access to payments and refunds" };
      throw e;
    });
  const lock = deps.lock === undefined ? paymentLock() : deps.lock;
  // Without Redis this runs unlocked: marking by hand and recording what Stripe already did send no
  // money, and records are write-once; a new cashback refuses to send without the lock (cashbackInner).
  const got = lock ? await lock(`reward:${referredSession}`, run) : await run();
  return got === "busy" ? { result: "unavailable", reason: "another payout of this reward is running; try again in a minute" } : got;
}

async function cashbackInner(customer: string, referredSession: string, deps: Deps): Promise<PayResult> {
  const { nowMs, settings, row, records, write, recorded, readCredit } = await context(customer, referredSession, deps);
  // A "void" reward (refunded, or within one household) may still have a cashback sent before that: recover it below.
  if (!row || row.status === "holding") return { result: "not-due" };
  if (row.status === "paid" || (await recorded(customer, referredSession))) return { result: "already-paid" };
  // Paid as a credit already (its record not written yet): record that, send nothing.
  const asCredit = await recoverCredit(customer, row, readCredit, write);
  if (asCredit) return asCredit;
  const stripe = deps.stripe === undefined ? stripeClient() : deps.stripe;
  if (!stripe) return { result: "unavailable", reason: "Stripe is not configured" };
  const cands = await candidatePayments(stripe, customer, records, row, rewardsFor(settings, row.offering).cashbackDays, nowMs);
  const prior = existingCashback(cands, referredSession);
  if (prior.succeeded) {
    // Paid before, but the record wasn't written (or not deployed yet): record it now.
    const done = prior.succeeded;
    await write(customer, recoveredPayout(row, done, (done.refund.created ?? nowMs / 1000) * 1000));
    return { result: "already-paid" };
  }
  if (prior.pending) return { result: "pending" };
  if (row.sameHousehold) return { result: "same-household" };
  if (row.status === "void" || !(await referredStillPaid(stripe, customer, row))) return { result: "not-due" };
  const refusal = await householdRefusal(customer, row, records, deps);
  if (refusal) return refusal;
  // All of it goes against an earlier reward whose purchase was refunded: nothing to send.
  if (row.amountMinor === 0) return recordOffset(customer, row, nowMs, write);
  // Earlier cashbacks are searched for on all of the referrer's payments (above), so none is missed;
  // a new one goes only onto a payment of a course whose payments this admin may see.
  const canSee = deps.canSee ?? (() => false);
  const visible = cands.filter((c) => c.recent && canSee(c.offering));
  const recent = visible.filter((c) => c.room >= row.amountMinor);
  if (!recent.length) return { result: "no-cashback", reason: visible.length ? "no recent payment has room for it" : "no recent platform payment of the referrer's you can see" };
  // New money goes out only under a lock shared by all server instances.
  const lock = deps.lock;
  if (!lock) return { result: "no-lock" };
  // One payout at a time per payment, across server instances: two rewards paid at once could
  // otherwise both see the same room and together refund the payment in full.
  let sent: { target: Candidate; refund: Stripe.Refund } | null = null;
  let busy = false;
  for (const target of recent) {
    const got = await lock(target.paymentIntent, async () => {
      const charge = await liveCharge(stripe, target.paymentIntent);
      if (!charge || charge.refunded || cashbackRoom(charge.amount, charge.amount_refunded) < row.amountMinor) return null;
      return stripe.refunds.create(
        {
          payment_intent: target.paymentIntent,
          amount: row.amountMinor,
          // The offset applied now, so recovering this cashback later records what was really done.
          metadata: { kind: REWARD_REFUND_KIND, referred_session: referredSession, offering: row.offering, offset: String(row.offsetMinor) },
        },
        // A failed cashback can be tried again: each attempt after a failure gets its own key.
        { idempotencyKey: `ap-referral-reward:${referredSession}:${prior.failed}` }
      );
    });
    if (got === "busy") busy = true;
    else if (got) {
      sent = { target, refund: got };
      break;
    }
  }
  if (!sent) return { result: "no-cashback", reason: busy ? "another payout on the same payment is running; try again in a minute" : "no recent payment has room for it" };
  const { target, refund } = sent;
  // Recorded as paid only once Stripe says it succeeded (card refunds usually do at once); a pending
  // one is found and recorded by the next attempt, a failed one is tried again.
  if (refund.status !== "succeeded") return refund.status === "failed" || refund.status === "canceled" ? { result: "no-cashback", reason: "Stripe refused the refund" } : { result: "pending" };
  try {
    await write(customer, payoutOf(row, nowMs, "cashback", { stripeSession: target.stripeSession, refund: refund.id }));
  } catch (e) {
    // The money went out; trying again finds the refund and only writes the record.
    throw new Error(`cashback ${refund.id} was sent but its record could not be written (${e instanceof Error ? e.message : String(e)}); try again to record it`);
  }
  return { result: "paid", method: "cashback" };
}

/**
 * The owner paid a due reward outside the platform (or chose to): records it. If a cashback for it
 * is found on Stripe, that is recorded instead.
 *
 * The household rule refuses here too, but the money may already be on its way, and a reward already
 * paid stays paid. So the owner can confirm that they sent it, naming the amount (`alreadySentMinor`):
 * the refusal then only becomes a flag on the record. Every other check stays.
 */
export function markRewardPaidManually(customer: string, referredSession: string, deps: Deps = {}, alreadySentMinor?: number): Promise<PayResult> {
  return oneAtATime(referredSession, deps, () => manualInner(customer, referredSession, deps, alreadySentMinor));
}

async function manualInner(customer: string, referredSession: string, deps: Deps, alreadySentMinor: number | undefined): Promise<PayResult> {
  const { nowMs, settings, rows, row, records, write, recorded, readCredit } = await context(customer, referredSession, deps);
  if (!row || row.status === "holding") return { result: "not-due" };
  if (row.status === "paid" || (await recorded(customer, referredSession))) return { result: "already-paid" };
  const asCredit = await recoverCredit(customer, row, readCredit, write);
  if (asCredit) return asCredit;
  const stripe = deps.stripe === undefined ? stripeClient() : deps.stripe;
  if (stripe) {
    const prior = existingCashback(await candidatePayments(stripe, customer, records, row, rewardsFor(settings, row.offering).cashbackDays, nowMs), referredSession);
    if (prior.succeeded) {
      const done = prior.succeeded;
      await write(customer, recoveredPayout(row, done, nowMs));
      return { result: "already-paid" };
    }
    // A cashback in progress might still succeed: don't record a second payment over it.
    if (prior.pending) return { result: "pending" };
  }
  const confirmed = alreadySentMinor !== undefined;
  if (row.sameHousehold && !confirmed) return { result: "same-household" };
  const byHand = rewardByHand(rows, row, nowMs);
  if (!byHand || (stripe && !(await referredStillPaid(stripe, customer, row)))) return { result: "not-due" };
  const refusal: PayResult | null = row.sameHousehold ? { result: "same-household" } : await householdRefusal(customer, row, records, deps);
  // With nothing to send there is nothing the owner could have sent: refused all the same.
  if (refusal && (!confirmed || byHand.amountMinor === 0)) return refusal;
  // The record says what was really sent: the amount the owner confirmed, or nothing is written.
  if (confirmed && alreadySentMinor !== byHand.amountMinor) return { result: "amount-changed" };
  if (byHand.amountMinor === 0) return recordOffset(customer, byHand, nowMs, write);
  const payout = payoutOf(byHand, nowMs, "manual");
  if (refusal) payout.household = refusal.result === "same-household" ? "same" : "unchecked";
  const written = await write(customer, payout);
  return written === "created" ? { result: "paid", method: "manual" } : { result: "already-paid" };
}

/**
 * The courses a reward credit may be used for: any course of the customer ("all") when the acting
 * admin owns every one, else the customer's courses this admin owns (as giving a credit by hand).
 */
export function rewardCreditOfferings(adminEmail: string | undefined, offering: string): "all" | string[] {
  if (canAdminGiveCredit(adminEmail, offering, "all")) return "all";
  const customer = customerOfOffering(offering);
  return listOfferingSlugs().filter((o) => customerOfOffering(o) === customer && canAdminSeeEnrollments(adminEmail, o));
}

/**
 * The referrer's verified email in Clerk (the primary one when verified, else another verified one),
 * or null: none verified, deleted account, Clerk unreachable. A credit belongs to whoever signs in
 * with that address, so it never goes to an address the referrer hasn't proven is theirs. The name on
 * the account comes along, to be kept next to the address.
 */
async function clerkReferrer(userId: string): Promise<Referrer | null> {
  try {
    const user = await (await clerkClient()).users.getUser(userId);
    const email = verifiedAccountEmail(user);
    const name = accountName(user);
    return email ? { email, ...(name ? { name } : {}) } : null;
  } catch {
    return null;
  }
}

/**
 * Pays one due reward as a credit for a later class: the credits feature's own credit
 * (config/credits/<id>.yaml) for the referrer's email, worth the reward, for the customer's courses
 * (all of them when `adminEmail` owns every course, else the ones they own). It comes off the
 * referrer's price at their next checkout, as any credit does. The natural payout for referrers with
 * no recent platform payment (past students of another platform, promoters), where cashback can't go.
 *
 * The same checks as cashback: Stripe first (a cashback already made for it is recorded instead; the
 * referred purchase must still be paid, not refunded or disputed); one credit per reward (its id comes
 * from the referred checkout); giving one needs the shared lock (Upstash Redis), as sending a
 * cashback does, so it can't race another payout of the same reward.
 */
export function payRewardAsCredit(customer: string, referredSession: string, adminEmail: string | undefined, deps: Deps = {}): Promise<PayResult> {
  const lock = deps.lock === undefined ? paymentLock() : deps.lock;
  const d: Deps = { ...deps, lock, creditOfferings: deps.creditOfferings ?? ((offering) => rewardCreditOfferings(adminEmail, offering)) };
  return oneAtATime(referredSession, d, () => creditInner(customer, referredSession, d));
}

async function creditInner(customer: string, referredSession: string, deps: Deps): Promise<PayResult> {
  const { nowMs, settings, row, records, write, recorded, readCredit } = await context(customer, referredSession, deps);
  if (!row || row.status === "holding") return { result: "not-due" };
  if (row.status === "paid" || (await recorded(customer, referredSession))) return { result: "already-paid" };
  // Given before, but its payout record wasn't written (or isn't deployed yet): record it now.
  const asCredit = await recoverCredit(customer, row, readCredit, write);
  if (asCredit) return asCredit;
  const stripe = deps.stripe === undefined ? stripeClient() : deps.stripe;
  if (!stripe) return { result: "unavailable", reason: "Stripe is not configured" };
  // A cashback of this reward already made (or on its way) is the payout: never a credit on top.
  const prior = existingCashback(await candidatePayments(stripe, customer, records, row, rewardsFor(settings, row.offering).cashbackDays, nowMs), referredSession);
  if (prior.succeeded) {
    await write(customer, recoveredPayout(row, prior.succeeded, nowMs));
    return { result: "already-paid" };
  }
  if (prior.pending) return { result: "pending" };
  if (row.sameHousehold) return { result: "same-household" };
  if (row.status === "void" || !(await referredStillPaid(stripe, customer, row))) return { result: "not-due" };
  const refusal = await householdRefusal(customer, row, records, deps);
  if (refusal) return refusal;
  if (row.amountMinor === 0) return recordOffset(customer, row, nowMs, write);
  if (!deps.lock) return { result: "no-lock" };
  const found = await (deps.referrerEmail ?? clerkReferrer)(row.referrer);
  const { email, name }: Partial<Referrer> = typeof found === "string" ? { email: found } : (found ?? {});
  if (!email) return { result: "unavailable", reason: "the referrer has no verified email" };
  const offerings = (deps.creditOfferings ?? (() => [row.offering]))(row.offering);
  if (offerings !== "all" && !offerings.length) return { result: "unavailable", reason: "you own no course this credit could be for" };
  const credit: Credit = {
    id: rewardCreditId(referredSession),
    email: email.trim().toLowerCase(),
    ...(name ? { name } : {}),
    amount: row.amountMinor,
    currency: row.currency,
    offerings,
    fromOffering: row.offering,
    createdAt: new Date(nowMs).toISOString(),
    source: "platform",
  };
  const given = await (deps.writeCredit ?? writeCredit)(customer, credit);
  // Written meanwhile by another attempt (the lock makes this rare): record that one as it is.
  const recordAs = given === "created" ? credit : ((await readCredit(customer, credit.id)) ?? credit);
  let written: "created" | "exists";
  try {
    written = await write(customer, creditPayout(row, recordAs));
  } catch (e) {
    // The credit is given; trying again finds it and only writes the record.
    throw new Error(`credit ${credit.id} was given but its record could not be written (${e instanceof Error ? e.message : String(e)}); try again to record it`);
  }
  // Another payout was recorded in between (only possible without the lock): say so, loudly.
  if (written === "exists" && given === "created") throw new Error(`credit ${credit.id} was given but this reward was already recorded as paid; check config/referral-payouts and delete the credit if it is extra`);
  return given === "created" ? { result: "paid", method: "credit" } : { result: "already-paid" };
}
