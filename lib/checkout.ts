import { logErrorText } from "@/lib/log-error";
import type Stripe from "stripe";
import { addDuration, parseDuration } from "./dates";
import type { Quote } from "@/lib/discounts";
import type { EnrollmentRecord, RefundRecord } from "@/lib/enrollment-records";
import { disputeStateOf, type DisputeEventKind, type DisputeRecord } from "@/lib/disputes";
import type { DisputedPayment } from "@/lib/dispute-alert";
import type { DisputeRecorded } from "@/lib/enrollment-writer";
import type { OfferingMeta } from "@/lib/offerings";
import { isCreditId } from "@/lib/credits";
import { GRANT_TTL_SECONDS } from "@/lib/paid-access-grant";
import { CHECKOUT_SOURCE } from "@/lib/stripe";
import { REWARD_REFUND_KIND } from "@/lib/referral-rewards";
import { isSafeSlug } from "@/lib/slug";

/** How long a created checkout stays payable; must leave most of GRANT_TTL_SECONDS after payment. */
export const CHECKOUT_EXPIRES_SECONDS = 60 * 60;
if (CHECKOUT_EXPIRES_SECONDS * 2 > GRANT_TTL_SECONDS) throw new Error("checkout lifetime must be well inside the grant window");

/** Everything Stripe needs to sell one offering to one signed-in user. Pure: no Stripe calls. */
/** Stripe limits each metadata value to 500 characters (and a session to 50 keys). */
const METADATA_VALUE_MAX = 500;
const METADATA_LIST_KEYS_MAX = 10;

/**
 * A list of ids as metadata without losing any: comma-joined, split across `key`, `key_1`, `key_2`…
 * at item boundaries. Throws rather than truncating, since a partial list would undercount uses.
 */
export function metadataList(key: string, items: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  let n = 0;
  let cur = "";
  const flush = () => {
    if (!cur) return;
    if (n >= METADATA_LIST_KEYS_MAX) throw new Error(`checkout: too many ${key} to record in Stripe metadata`);
    out[n === 0 ? key : `${key}_${n}`] = cur;
    n++;
    cur = "";
  };
  for (const item of items) {
    if (item.length > METADATA_VALUE_MAX) throw new Error(`checkout: ${key} item too long for Stripe metadata`);
    if (cur && cur.length + 1 + item.length > METADATA_VALUE_MAX) flush();
    cur = cur ? `${cur},${item}` : item;
  }
  flush();
  return out;
}

export function buildCheckoutSessionParams(input: {
  offeringSlug: string;
  offering: OfferingMeta;
  customer: string;
  userId: string;
  email: string;
  origin: string;
  nowSeconds?: number;
  /** This buyer's price after discounts (lib/discounts-load.ts); omitted means the list price. */
  quote?: Quote;
  /** Who referred this buyer (already checked: lib/referrals.ts referralCredit). */
  referredBy?: string | null;
  /** The buyer ticked "email me about future classes" (consent to the mailing list). */
  newsOptIn?: boolean;
}): Stripe.Checkout.SessionCreateParams {
  const { offeringSlug, offering, customer, userId, email, origin, quote, referredBy, newsOptIn } = input;
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const amount = offering.enrollment?.amount;
  if (offering.enrollment?.status !== "open" || amount === undefined) {
    throw new Error(`offering ${offeringSlug} is not open for platform checkout`);
  }
  // Set server-side, so the buyer can't change which offering or account the payment is for. The
  // access length is snapshotted too: the terms of this purchase, even if offering.yaml changes, or
  // can't be read, when the webhook (or a retry of it) records the payment. So is the title, for the
  // welcome email.
  const course = offering.access?.course;
  const metadata = {
    source: CHECKOUT_SOURCE,
    offering: offeringSlug,
    customer,
    user_id: userId,
    email,
    access_course: course ? `${course.count} ${course.unit}` : "unlimited",
    // Not ending in half of a character, which Stripe's client can't send.
    title: offering.title.slice(0, METADATA_VALUE_MAX).replace(/[\uD800-\uDBFF]$/, ""),
    ...(referredBy ? { referred_by: referredBy } : {}),
    ...(newsOptIn ? { news_opt_in: "1" } : {}),
    // What was discounted, for the enrollment record (counting uses, reports). Ids and codes only.
    ...(quote && quote.applied.length
      ? {
          list_amount: String(quote.listMinor),
          ...metadataList("discounts", quote.applied.map((a) => a.id)),
          ...metadataList("codes", quote.applied.flatMap((a) => (a.code ? [a.code] : []))),
        }
      : {}),
  };
  const unitAmount = quote ? quote.totalMinor : Math.round(amount * 100);
  const productName = quote && quote.applied.length ? `${offering.title} (${quote.applied.map((a) => a.label).join(", ")})` : offering.title;
  return {
    mode: "payment",
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: offering.enrollment.currency ?? "usd",
          unit_amount: unitAmount,
          product_data: { name: productName.slice(0, 250) },
        },
      },
    ],
    // A credit counts as used once the payment's record is deployed; until then a 24 h hold keeps it
    // off other checkouts (lib/credit-reserve.ts). A delayed method (bank debit) settles days later,
    // after the hold, so with a credit the buyer pays by card (wallets included), which settles now.
    ...(quote?.applied.some((a) => isCreditId(a.id)) ? { allowed_payment_method_types: ["card" as const] } : {}),
    // The login email: shown read-only at checkout and used for the receipt.
    customer_email: email,
    client_reference_id: userId,
    metadata,
    payment_intent_data: { metadata },
    // Stripe's default is 24 h. One hour (Stripe's minimum is 30 min) keeps every payment well inside
    // the post-payment grant window, which is fixed from the session's creation (see paid-access-grant).
    expires_at: now + CHECKOUT_EXPIRES_SECONDS,
    success_url: `${origin}/p/${offeringSlug}/checkout/return?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/p/${offeringSlug}`,
  };
}

/** Our checkout's metadata, or null if the session was not created by this platform. */
export function platformCheckoutMetadata(session: Pick<Stripe.Checkout.Session, "metadata">): {
  offering: string;
  customer: string;
  userId: string;
  email: string;
  /** "3 month" or "unlimited" as sold; undefined only for sessions created before the snapshot. */
  accessCourse?: string;
  /** The course's title as sold; undefined for sessions created before it was kept. */
  title?: string;
  listAmount?: number;
  discounts?: string[];
  codes?: string[];
  referredBy?: string;
  newsOptIn?: true;
} | null {
  const m = session.metadata ?? {};
  if (m.source !== CHECKOUT_SOURCE || !m.offering || !m.customer || !m.user_id || !m.email) return null;
  const list = (key: string) =>
    Object.keys(m)
      .filter((k) => k === key || new RegExp(`^${key}_\\d{1,2}$`).test(k))
      .sort((a, b) => (a === key ? -1 : b === key ? 1 : Number(a.slice(key.length + 1)) - Number(b.slice(key.length + 1))))
      .flatMap((k) => (m[k] ?? "").split(","))
      .filter((x) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(x));
  const listAmount = m.list_amount && /^\d{1,12}$/.test(m.list_amount) ? Number(m.list_amount) : undefined;
  return {
    offering: m.offering,
    customer: m.customer,
    userId: m.user_id,
    email: m.email,
    accessCourse: m.access_course,
    ...(m.title ? { title: m.title } : {}),
    ...(listAmount !== undefined ? { listAmount } : {}),
    ...(list("discounts").length ? { discounts: list("discounts") } : {}),
    ...(list("codes").length ? { codes: list("codes") } : {}),
    ...(m.referred_by && /^user_[A-Za-z0-9]{10,64}$/.test(m.referred_by) ? { referredBy: m.referred_by } : {}),
    ...(m.news_opt_in === "1" ? { newsOptIn: true as const } : {}),
  };
}

export type WebhookDeps = {
  loadOffering(slug: string): OfferingMeta;
  customerOfOffering(slug: string): string | null;
  writeRecord(customer: string, record: EnrollmentRecord): Promise<"created" | "exists">;
  /** The checkout session that created a payment intent (for refunds), or null when there is none. */
  findCheckoutSession?(paymentIntent: string): Promise<Pick<Stripe.Checkout.Session, "id" | "metadata"> | null>;
  /** Counts the discounts of a recorded payment at once, before its record is deployed (new or a retry). Best effort. */
  markUse?(customer: string, use: { checkout: string; email: string; discounts?: string[] }): Promise<void>;
  /** Gives them back once a full refund is recorded (new or a retry). Best effort. */
  markUseBack?(customer: string, use: { checkout: string; email: string; discounts?: string[] }): Promise<void>;
  writeRefund?(customer: string, refund: RefundRecord): Promise<"created" | "exists">;
  /** The refunds of a payment intent (to tell a referral cashback from a refund of the course). */
  listRefunds?(paymentIntent: string): Promise<Pick<Stripe.Refund, "amount" | "created" | "metadata" | "status">[]>;
  /** After a new enrollment is written (e.g. add the buyer to the email list), with the course's title as sold, if known. Never fails the webhook. */
  afterRecorded?(customer: string, record: EnrollmentRecord, soldTitle?: string): Promise<void>;
  /** After a paid checkout is recorded (new or a retry): idempotent, access-critical; a failure makes Stripe retry. */
  afterPaid?(customer: string, record: EnrollmentRecord): Promise<void>;
  /** Records a dispute event and says what stands of the dispute; `lift`: closed without a decision (recordDispute). */
  writeDispute?(customer: string, dispute: DisputeRecord, opts: { lift: boolean; prevented: boolean }): Promise<DisputeRecorded>;
  /** What stands of a dispute now, for an event that changes nothing itself. */
  readDispute?(customer: string, dispute: { stripeSession: string; dispute: string }): Promise<DisputeRecord | undefined>;
  /** After a dispute event is recorded (new or a retry), with the record that stands: idempotent pause or its end, at once; a failure makes Stripe retry. */
  afterDispute?(customer: string, dispute: DisputeRecord, buyer: { email: string; userId: string }): Promise<void>;
  /** Tells the owner about a card dispute of one of our payments; a failure makes Stripe retry. */
  alertDispute?(dispute: Stripe.Dispute, closed: boolean, payment: DisputedPayment): Promise<void>;
  /** After a full refund is recorded (new or a retry): idempotent revocations; a failure makes Stripe retry. */
  afterRefunded?(customer: string, refund: RefundRecord, buyer: { email: string; userId: string; stripeSession: string }): Promise<void>;
};

export type WebhookOutcome =
  | { result: "ignored"; reason: string }
  | { result: "recorded" | "already-recorded" | "refunded" | "already-refunded" | "dispute-alerted" | "dispute-followed"; customer: string; offering: string; session: string };

/** A step that must neither fail the webhook nor make Stripe retry: the next deploy does the same. */
async function bestEffort(what: string, step: Promise<void> | undefined): Promise<void> {
  await step?.catch((e: unknown) => console.error(`[stripe] ${what}: ${e instanceof Error ? e.name : "error"}`));
}

/**
 * Turns a verified Stripe event into an enrollment record. Throws when a paid checkout of ours can't
 * be recorded (an offering of nobody, missing users repository, write failure), so the webhook answers
 * 500 and Stripe retries; ignores everything that isn't a paid checkout created by this platform.
 */
export async function handleStripeEvent(event: Stripe.Event, deps: WebhookDeps): Promise<WebhookOutcome> {
  if (event.type === "charge.refunded") return handleRefund(event, deps);
  if (event.type === "charge.dispute.created" || event.type === "charge.dispute.funds_withdrawn" || event.type === "charge.dispute.closed") return handleDispute(event, deps);
  if (event.type !== "checkout.session.completed" && event.type !== "checkout.session.async_payment_succeeded") {
    return { result: "ignored", reason: `event ${event.type}` };
  }
  const session = event.data.object as Stripe.Checkout.Session;
  const meta = platformCheckoutMetadata(session);
  if (!meta) return { result: "ignored", reason: "not a course-platform checkout" };
  if (session.payment_status !== "paid") return { result: "ignored", reason: `payment ${session.payment_status}` };

  const owner = deps.customerOfOffering(meta.offering);
  if (owner !== meta.customer) {
    throw new Error(`checkout ${session.id}: offering ${meta.offering} belongs to ${owner ?? "no customer"}, not ${meta.customer}`);
  }
  const paidAt = new Date(event.created * 1000).toISOString();
  const record: EnrollmentRecord = {
    email: meta.email,
    offering: meta.offering,
    paidAt,
    stripeSession: session.id,
    source: "stripe",
    userId: meta.userId,
  };
  // The access length sold with this checkout (metadata snapshot); the current offering.yaml only for
  // sessions created before snapshots existed. It is read only for those: a mistake in it must not
  // keep a payment from being recorded (#493).
  const sold = meta.accessCourse === undefined ? deps.loadOffering(meta.offering).access?.course : meta.accessCourse === "unlimited" ? undefined : parseDuration(meta.accessCourse);
  if (sold === null) throw new Error(`checkout ${session.id}: unreadable access length ${JSON.stringify(meta.accessCourse)}`);
  if (sold) record.until = addDuration(paidAt.slice(0, 10), sold);
  if (session.customer_details?.name) record.name = session.customer_details.name;
  if (typeof session.amount_total === "number") record.amount = session.amount_total;
  if (session.currency) record.currency = session.currency;
  if (meta.referredBy) record.referredBy = meta.referredBy;
  if (meta.newsOptIn) record.newsOptIn = true;
  if (meta.discounts) {
    record.discounts = meta.discounts;
    if (meta.listAmount !== undefined) record.listAmount = meta.listAmount;
    if (meta.codes) record.codes = meta.codes;
  }

  const written = await deps.writeRecord(meta.customer, record);
  // On every delivery, so a retry makes up for a mark that got lost; the checkout id keeps it one use.
  await bestEffort(`discount use of ${session.id}`, deps.markUse?.(meta.customer, { checkout: session.id, email: meta.email, discounts: meta.discounts }));
  if (written === "created" && deps.afterRecorded) {
    try {
      await deps.afterRecorded(meta.customer, record, meta.title);
    } catch (e) {
      // The payment is recorded; a side effect failing must not make Stripe retry it.
      console.error(`[stripe] after-record step for ${session.id} failed: ${logErrorText(e)}`);
    }
  }
  // After the one-time steps (so a failure here can't skip them on the retry): runs on every
  // delivery, also when the record already exists, and fails the webhook on error.
  if (deps.afterPaid) await deps.afterPaid(meta.customer, record);
  return {
    result: written === "created" ? "recorded" : "already-recorded",
    customer: meta.customer,
    offering: meta.offering,
    session: session.id,
  };
}

/**
 * A refunded charge: when it is fully refunded and was paid through one of our checkouts, record the
 * refund (the enrollment then stops granting access after the next deploy, and counting as a discount
 * use at once when Redis is set up). Partial refunds keep access: the buyer still paid for the class. Throws when a full refund
 * of ours can't be recorded, so Stripe retries.
 */
async function handleRefund(event: Stripe.Event, deps: WebhookDeps): Promise<WebhookOutcome> {
  const charge = event.data.object as Stripe.Charge;
  if (!charge.refunded || charge.amount_refunded < charge.amount) return { result: "ignored", reason: "partial refund" };
  const paymentIntent = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
  if (!paymentIntent) return { result: "ignored", reason: "charge without a payment intent" };
  if (!deps.findCheckoutSession || !deps.writeRefund) throw new Error("refunds are not wired up");
  // A referral cashback (lib/referral-payouts.ts) is a partial refund that leaves part of the payment;
  // if cashbacks ever add up to the whole charge, the last refund is a cashback: that is a reward
  // paid, not a refund of the course, so access stays. A refund made by hand after them still counts.
  // A key that can't read refunds (the minimal checkout key) can't have made cashbacks either (they
  // need Refunds: Write and list refunds first), so the refund is recorded as before.
  if (deps.listRefunds) {
    const listed = await deps.listRefunds(paymentIntent).catch((e: unknown) => {
      console.warn(`[stripe] refunds of ${paymentIntent} not readable (${logErrorText(e)}); treating as a refund of the course`);
      return [];
    });
    const done = listed.filter((r) => r.status !== "failed" && r.status !== "canceled");
    const last = done.sort((a, b) => b.created - a.created)[0];
    if (last?.metadata?.kind === REWARD_REFUND_KIND) return { result: "ignored", reason: "referral cashback" };
  }
  const session = await deps.findCheckoutSession(paymentIntent);
  if (!session) return { result: "ignored", reason: "no checkout session for this payment" };
  const meta = platformCheckoutMetadata(session);
  if (!meta) return { result: "ignored", reason: "not a course-platform checkout" };
  const owner = deps.customerOfOffering(meta.offering);
  if (owner !== meta.customer) {
    throw new Error(`refund of ${session.id}: offering ${meta.offering} belongs to ${owner ?? "no customer"}, not ${meta.customer}`);
  }
  const refund: RefundRecord = {
    stripeSession: session.id,
    offering: meta.offering,
    refundedAt: new Date(event.created * 1000).toISOString(),
    amount: charge.amount_refunded,
    source: "stripe",
  };
  if (charge.currency) refund.currency = charge.currency;
  const written = await deps.writeRefund(meta.customer, refund);
  await bestEffort(`discount use of ${session.id}`, deps.markUseBack?.(meta.customer, { checkout: session.id, email: meta.email, discounts: meta.discounts }));
  // Revoking what the refund ends (e.g. the Zoom registration) must not be lost to a transient
  // failure: it runs on every delivery, also when the refund was already recorded, and a failure
  // fails the webhook so Stripe retries. Each step is idempotent.
  if (deps.afterRefunded) await deps.afterRefunded(meta.customer, refund, { email: meta.email, userId: meta.userId, stripeSession: session.id });
  return { result: written === "created" ? "refunded" : "already-refunded", customer: meta.customer, offering: meta.offering, session: session.id };
}

/**
 * A card dispute of a payment made through one of our checkouts. A formal one closes the access that
 * payment gives while it is open, gives it back when it is won, and ends it like a full refund when it
 * is lost (lib/disputes.ts): first the record, then the live state, then the owner's alert, each safe
 * to repeat, and a failure of any makes Stripe retry. An inquiry only alerts. The platform never
 * answers, accepts or refunds a dispute. Other payments of the Stripe account are ignored.
 *
 * A dispute that opens sends `created` and `funds_withdrawn`, in any order; an inquiry that becomes one
 * may send only the second. Either pauses, and the one that wrote the record tells the owner, so there
 * is one alert, and a retry of that event still sends it if it failed. The same for a dispute that opens
 * as lost, which is closed as lost too.
 */
async function handleDispute(event: Stripe.ChargeDisputeCreatedEvent | Stripe.ChargeDisputeFundsWithdrawnEvent | Stripe.ChargeDisputeClosedEvent, deps: WebhookDeps): Promise<WebhookOutcome> {
  const dispute = event.data.object;
  const paymentIntent = typeof dispute.payment_intent === "string" ? dispute.payment_intent : dispute.payment_intent?.id;
  if (!paymentIntent) return { result: "ignored", reason: "dispute without a payment intent" };
  const kind = event.type.slice("charge.dispute.".length) as DisputeEventKind;
  const change = disputeStateOf(dispute.status, kind);
  // Taken for a lost one: the loss has its own event, but after a win the owner should know (below).
  if (kind === "funds_withdrawn" && !change && dispute.status !== "lost") return { result: "ignored", reason: `funds withdrawn for a dispute already ${dispute.status}` };
  if (!deps.findCheckoutSession || !deps.writeDispute || !deps.readDispute || !deps.afterDispute || !deps.alertDispute) throw new Error("disputes are not wired up");
  const session = await deps.findCheckoutSession(paymentIntent);
  if (!session) return { result: "ignored", reason: "no checkout session for this payment" };
  const meta = platformCheckoutMetadata(session);
  if (!meta) return { result: "ignored", reason: "not a course-platform checkout" };
  const outcome = { customer: meta.customer, offering: meta.offering, session: session.id };
  // A course that isn't here (any more) has no access to pause: the owner is still told of the deadline.
  const ours = deps.customerOfOffering(meta.offering) === meta.customer;
  let access: DisputedPayment["access"] = null;
  // Told by the other event that opened this dispute (whose own retries make sure of it).
  let told = kind === "funds_withdrawn";
  const at = new Date(event.created * 1000).toISOString();
  // The money was taken once more after the win: a new round, which only its decision settles for access.
  const takenAgain = (standing?: DisputeRecord) => kind === "funds_withdrawn" && standing?.state === "won" && Date.parse(at) > Date.parse(standing.at);
  let withdrawnAgain = false;
  if (ours && !change) {
    const standing = await deps.readDispute(meta.customer, { stripeSession: session.id, dispute: dispute.id });
    withdrawnAgain = takenAgain(standing);
    // An inquiry heard after the dispute it became is old news too. What stands is the owner's to know otherwise.
    if (kind === "created") told = standing !== undefined;
    else if (standing) access = standing.state;
  }
  if (change && ours) {
    const record: DisputeRecord = {
      dispute: dispute.id,
      stripeSession: session.id,
      offering: meta.offering,
      state: change === "lift" ? "won" : change,
      at,
      amount: dispute.amount,
      currency: dispute.currency,
      source: "stripe",
      event: event.id,
    };
    const { standing = record, writtenBy, nothingToLift, before, retried } = await deps.writeDispute(meta.customer, record, { lift: change === "lift", prevented: dispute.status === "prevented" });
    if (!nothingToLift) {
      // What stands decides, not this event: Stripe may send them late, twice and out of order.
      await deps.afterDispute(meta.customer, standing, { email: meta.email, userId: meta.userId });
      // Prevented with nothing paused: recorded, but nothing was given back.
      if (change !== "lift" || before === "open") access = standing.state;
    }
    // "Opened" after the decision is old news; that alert is out.
    if (change === "open") told = standing.state !== "open" || (writtenBy ? writtenBy !== event.id : kind === "funds_withdrawn");
    // Lost already, by another event: that one tells. A retry of this one still sends its own alert.
    if (change === "lost") told = !retried && (before === "lost" || (writtenBy !== undefined && writtenBy !== event.id));
    withdrawnAgain = takenAgain(standing);
  }
  if (withdrawnAgain) told = false;
  if (told) return { result: "dispute-followed", ...outcome };
  await deps.alertDispute(dispute, kind === "closed", { offering: meta.offering, session: session.id, access, ...(withdrawnAgain ? { withdrawnAgain } : {}) });
  return { result: "dispute-alerted", ...outcome };
}

/** How far back a payment by the same user for the same course blocks a new checkout (seconds). */
export const REPEAT_PAYMENT_WINDOW_SECONDS = 24 * 3600;

/** A platform payment found in Stripe: when it was made, and whether it was refunded in full. */
export type FoundPayment = { created: number; refunded: boolean };

/**
 * A recent, not refunded payment by this user for this offering (our checkouts tag each payment
 * with `user_id` and `offering`), or null. Covers the minutes before the payment's record is
 * deployed, e.g. when the buyer pays again from another device. Stripe's search is a little behind
 * (up to about a minute), so it is a guard, not a lock.
 */
export async function recentPaymentFor(
  search: (query: string) => Promise<FoundPayment[]>,
  userId: string,
  offeringSlug: string,
  nowSec: number = Math.floor(Date.now() / 1000)
): Promise<FoundPayment | null> {
  // Both go into the query as they are: only safe characters.
  if (!/^user_[A-Za-z0-9]{10,64}$/.test(userId) || !isSafeSlug(offeringSlug)) return null;
  const since = nowSec - REPEAT_PAYMENT_WINDOW_SECONDS;
  const query = `status:"succeeded" AND metadata["source"]:"${CHECKOUT_SOURCE}" AND metadata["user_id"]:"${userId}" AND metadata["offering"]:"${offeringSlug}" AND created>${since}`;
  const found = (await search(query)).filter((p) => !p.refunded && p.created > since);
  return found.sort((a, b) => b.created - a.created)[0] ?? null;
}
