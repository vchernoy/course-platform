import type Stripe from "stripe";
import { addDuration, parseDuration } from "./dates";
import type { EnrollmentRecord } from "@/lib/enrollment-records";
import type { OfferingMeta } from "@/lib/offerings";
import { GRANT_TTL_SECONDS } from "@/lib/paid-access-grant";
import { CHECKOUT_SOURCE } from "@/lib/stripe";

/** How long a created checkout stays payable; must leave most of GRANT_TTL_SECONDS after payment. */
export const CHECKOUT_EXPIRES_SECONDS = 60 * 60;
if (CHECKOUT_EXPIRES_SECONDS * 2 > GRANT_TTL_SECONDS) throw new Error("checkout lifetime must be well inside the grant window");

/** Everything Stripe needs to sell one offering to one signed-in user. Pure: no Stripe calls. */
export function buildCheckoutSessionParams(input: {
  offeringSlug: string;
  offering: OfferingMeta;
  customer: string;
  userId: string;
  email: string;
  origin: string;
  nowSeconds?: number;
}): Stripe.Checkout.SessionCreateParams {
  const { offeringSlug, offering, customer, userId, email, origin } = input;
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const amount = offering.enrollment?.amount;
  if (offering.enrollment?.status !== "open" || amount === undefined) {
    throw new Error(`offering ${offeringSlug} is not open for platform checkout`);
  }
  // Set server-side, so the buyer can't change which offering or account the payment is for. The
  // access length is snapshotted too: the terms of this purchase, even if offering.yaml changes
  // before the webhook (or a retry of it) records the payment.
  const course = offering.access?.course;
  const metadata = {
    source: CHECKOUT_SOURCE,
    offering: offeringSlug,
    customer,
    user_id: userId,
    email,
    access_course: course ? `${course.count} ${course.unit}` : "unlimited",
  };
  return {
    mode: "payment",
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: offering.enrollment.currency ?? "usd",
          unit_amount: Math.round(amount * 100),
          product_data: { name: offering.title.slice(0, 250) },
        },
      },
    ],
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
} | null {
  const m = session.metadata ?? {};
  if (m.source !== CHECKOUT_SOURCE || !m.offering || !m.customer || !m.user_id || !m.email) return null;
  return { offering: m.offering, customer: m.customer, userId: m.user_id, email: m.email, accessCourse: m.access_course };
}

export type WebhookDeps = {
  loadOffering(slug: string): OfferingMeta;
  customerOfOffering(slug: string): string | null;
  writeRecord(customer: string, record: EnrollmentRecord): Promise<"created" | "exists">;
};

export type WebhookOutcome =
  | { result: "ignored"; reason: string }
  | { result: "recorded" | "already-recorded"; customer: string; offering: string; session: string };

/**
 * Turns a verified Stripe event into an enrollment record. Throws when a paid checkout of ours can't
 * be recorded (unknown offering, missing users repository, write failure), so the webhook answers
 * 500 and Stripe retries; ignores everything that isn't a paid checkout created by this platform.
 */
export async function handleStripeEvent(event: Stripe.Event, deps: WebhookDeps): Promise<WebhookOutcome> {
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
  const offering = deps.loadOffering(meta.offering);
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
  // sessions created before snapshots existed.
  const sold = meta.accessCourse === undefined ? offering.access?.course : meta.accessCourse === "unlimited" ? undefined : parseDuration(meta.accessCourse);
  if (sold === null) throw new Error(`checkout ${session.id}: unreadable access length ${JSON.stringify(meta.accessCourse)}`);
  if (sold) record.until = addDuration(paidAt.slice(0, 10), sold);
  if (session.customer_details?.name) record.name = session.customer_details.name;
  if (typeof session.amount_total === "number") record.amount = session.amount_total;
  if (session.currency) record.currency = session.currency;

  const written = await deps.writeRecord(meta.customer, record);
  return {
    result: written === "created" ? "recorded" : "already-recorded",
    customer: meta.customer,
    offering: meta.offering,
    session: session.id,
  };
}
