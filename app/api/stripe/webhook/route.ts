import type Stripe from "stripe";
import { sendAlert } from "@/lib/alerts";
import { handleStripeEvent } from "@/lib/checkout";
import { customerOfOffering } from "@/lib/content-roots";
import { writeEnrollmentRecord, writeRefundRecord } from "@/lib/enrollment-writer";
import { kitSubscribe, kitTags } from "@/lib/kit";
import { loadOffering } from "@/lib/offerings";
import { loadWelcomeIntro, sendWelcomeEmail } from "@/lib/welcome-email";
import { eventMatchesKeyMode, stripeClient, stripeWebhookSecret } from "@/lib/stripe";
import { recordZoomPayment, zoomAfterRefund } from "@/lib/zoom-join";

export const runtime = "nodejs";

/**
 * Stripe webhook (#21). Verifies the signature, then records paid checkouts created by this platform
 * as enrollment files in the customer's users repository, and full refunds of them (`charge.refunded`)
 * as refund files next to them. Answers 500 when a paid checkout of ours
 * could not be recorded, so Stripe retries (for up to 3 days) and the failure shows in the dashboard,
 * and alerts the owner (Slack / email, lib/alerts.ts) on each failed attempt.
 */
export async function POST(request: Request) {
  const stripe = stripeClient();
  const secret = stripeWebhookSecret();
  if (!stripe || !secret) return new Response("Payments are not configured", { status: 503 });

  const signature = request.headers.get("stripe-signature");
  if (!signature) return new Response("Missing signature", { status: 400 });
  const payload = await request.text();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(payload, signature, secret);
  } catch {
    return new Response("Bad signature", { status: 400 });
  }
  // Only events of the mode this deployment's key is for (live or test) are recorded; 200, so Stripe
  // doesn't retry what will never be ours.
  if (!eventMatchesKeyMode(event)) {
    console.info(`[stripe] ${event.id} ${event.type}: ignored (other Stripe mode)`);
    return Response.json({ received: true, result: "ignored" });
  }

  try {
    const outcome = await handleStripeEvent(event, {
      loadOffering,
      customerOfOffering,
      writeRecord: (customer, record) => writeEnrollmentRecord(customer, record),
      writeRefund: (customer, refund) => writeRefundRecord(customer, refund),
      // A new purchase stands against an earlier refund's Zoom block at once (#68). Retried by Stripe
      // on failure; a no-op for buyers without a refund on record.
      afterPaid: async (_customer, record) => {
        if (record.userId) await recordZoomPayment(record.userId, record.offering, "paid", record.stripeSession);
      },
      // Buyers who ticked "email me about future classes" join the customer's Kit list, tagged with the
      // course (no-op without a Kit key); a purchase alone is not consent to a mailing list. Everyone
      // gets the welcome email (no-op without a Resend key). Independent: one failing doesn't skip the other.
      afterRecorded: async (customer, record) => {
        const [kit] = await Promise.allSettled([
          record.newsOptIn ? kitSubscribe(customer, record.email, [kitTags.student(record.offering)], { firstName: record.name?.split(/\s+/)[0] }) : Promise.resolve("skipped"),
          (async () => {
            const offering = loadOffering(record.offering);
            await sendWelcomeEmail(customer, {
              record,
              offeringTitle: offering.title,
              siteOrigin: new URL(request.url).origin,
              modules: offering.modules.filter((m) => !m.draft),
              intro: loadWelcomeIntro(record.offering),
            });
          })(),
        ]);
        if (kit.status === "rejected") throw kit.reason;
      },
      // The buyer's personal Zoom link stops working (#68; no-op without Zoom registration).
      afterRefunded: async (customer, refund, buyer) => {
        // Durable at once (the deployed records lag); the link is cancelled only if access ended (#68).
        await zoomAfterRefund(customer, refund.offering, loadOffering(refund.offering), buyer);
      },
      findCheckoutSession: async (paymentIntent) => (await stripe.checkout.sessions.list({ payment_intent: paymentIntent, limit: 1 })).data[0] ?? null,
      listRefunds: (paymentIntent) => stripe.refunds.list({ payment_intent: paymentIntent, limit: 100 }).autoPagingToArray({ limit: 10_000 }),
    });
    // No PII in logs: event, outcome, offering and checkout ids only.
    console.info(`[stripe] ${event.id} ${event.type}: ${outcome.result}${"session" in outcome ? ` ${outcome.offering} ${outcome.session}` : ` (${outcome.reason})`}`);
    return Response.json({ received: true, result: outcome.result });
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    console.error(`[stripe] ${event.id} ${event.type} failed: ${reason}`);
    const obj = event.data.object as { id?: string; metadata?: Record<string, string> | null };
    await sendAlert({
      title: event.type === "charge.refunded" ? "Refund not recorded" : "Payment not recorded",
      details: {
        "Stripe event": `${event.id} (${event.type})`,
        Object: obj.id,
        Offering: obj.metadata?.offering,
        Error: reason,
        "What happens": "Stripe retries for up to 3 days. Find the payment in the Stripe dashboard by this id; the buyer may not have access yet.",
      },
    });
    return new Response("Could not record the enrollment", { status: 500 });
  }
}
