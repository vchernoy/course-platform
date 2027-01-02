import type Stripe from "stripe";
import { alertChannels, sendAlert } from "@/lib/alerts";
import { handleStripeEvent } from "@/lib/checkout";
import { contentFileProblem } from "@/lib/content-file-problem";
import { customerOfOffering } from "@/lib/content-roots";
import { markUse, markUseBack } from "@/lib/discount-live-uses";
import { disputeAlert } from "@/lib/dispute-alert";
import type { EnrollmentRecord } from "@/lib/enrollment-records";
import { disputeInSource, recordDispute, writeEnrollmentRecord, writeRefundRecord } from "@/lib/enrollment-writer";
import { kitSubscribe, kitTags } from "@/lib/kit";
import { logErrorText } from "@/lib/log-error";
import { loadOffering } from "@/lib/offerings";
import { loadWelcomeIntro, sendWelcomeEmail } from "@/lib/welcome-email";
import { eventMatchesKeyMode, stripeClient, stripeWebhookSecret } from "@/lib/stripe";
import { zoomAfterDispute, zoomAfterPaid, zoomAfterRefund } from "@/lib/zoom-join";

export const runtime = "nodejs";

const RECORDED_NOTE = {
  Payment: "The enrollment is recorded and goes live with the next deploy. Stripe retries the step after it (the buyer's Zoom state) for up to 3 days; until then their personal Zoom link may not work.",
  Refund: "The refund is recorded and ends access with the next deploy. Stripe retries the step after it (ending access and the Zoom link at once) for up to 3 days.",
};

const DISPUTE_NOTE = {
  untouched: "Stripe retries for up to 3 days. Look at the dispute in the Stripe dashboard; the payment may not be from this platform.",
  failing: "Stripe retries for up to 3 days. Until then the dispute isn't recorded here and the buyer's access is as it was. Look at the dispute in the Stripe dashboard: it may have a date to answer by.",
  recorded: "The dispute is recorded, and access follows it with the next deploy. Stripe retries the step after it (the pass of a fresh buyer and personal Zoom links, at once) for up to 3 days. Look at the dispute in the Stripe dashboard: it may have a date to answer by.",
  done: "Access already follows the dispute; only this message's details are missing. Stripe retries for up to 3 days. Look at the dispute in the Stripe dashboard: it may have a date to answer by.",
};

/** Tells the owner that somebody paid for a course that nobody can open now: a mistake in its file doesn't stop a payment (#493). */
async function alertPaidButBroken(record: EnrollmentRecord, problem: string): Promise<void> {
  await sendAlert({
    title: "Payment recorded, but its course can't be opened",
    details: {
      Object: record.stripeSession,
      Offering: record.offering,
      Error: problem,
      "What happens": "The enrollment is recorded and the buyer gets the welcome email, but nobody can open the course until this mistake is corrected and deployed.",
    },
  });
}

/**
 * Stripe webhook (#21). Verifies the signature, then records paid checkouts created by this platform
 * as enrollment files in the customer's users repository, and full refunds of them (`charge.refunded`)
 * as refund files next to them. A formal card dispute of one of them is recorded too, pauses its
 * access until it is won, and alerts the owner. Answers 500 when a paid checkout of ours
 * could not be recorded, or a step after it that must not be lost failed, so Stripe retries (for up
 * to 3 days) and the failure shows in the dashboard, and alerts the owner (Slack / email, lib/alerts.ts) on each failed attempt.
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

  // What was already written when a later step fails, so the alert says what is really missing.
  const written: { what: "Payment" | "Refund" | null } = { what: null };
  // How far a dispute's change of access got, for the same reason.
  const disputed: { access: "untouched" | "failing" | "recorded" | "done" } = { access: "untouched" };
  try {
    const outcome = await handleStripeEvent(event, {
      loadOffering,
      customerOfOffering,
      writeRecord: async (customer, record) => {
        const result = await writeEnrollmentRecord(customer, record);
        written.what = "Payment";
        return result;
      },
      writeRefund: async (customer, refund) => {
        const result = await writeRefundRecord(customer, refund);
        written.what = "Refund";
        return result;
      },
      // Limits of discounts count this payment, or its refund, from now on, not from the next deploy.
      markUse,
      markUseBack,
      // A new purchase stands against an earlier refund's Zoom block at once (#68). Retried by Stripe
      // on failure only for a course with Zoom registration, or one that can't be read now.
      afterPaid: async (_customer, record) => {
        if (record.userId) await zoomAfterPaid(record.userId, record.offering, loadOffering, record.stripeSession);
      },
      // Buyers who ticked "email me about future classes" join the customer's Kit list, tagged with the
      // course (no-op without a Kit key); a purchase alone is not consent to a mailing list. Everyone
      // gets the welcome email (no-op without a Resend key). Independent: one failing doesn't skip the other.
      afterRecorded: async (customer, record, soldTitle) => {
        const [kit] = await Promise.allSettled([
          record.newsOptIn ? kitSubscribe(customer, record.email, [kitTags.student(record.offering)], { firstName: record.name?.split(/\s+/)[0] }) : Promise.resolve("skipped"),
          (async () => {
            // While the course can't be read, the email has the title as sold and no next session.
            const problem = contentFileProblem("offerings", record.offering);
            const course = problem === null ? loadOffering(record.offering) : undefined;
            await sendWelcomeEmail(customer, {
              record,
              offeringTitle: course?.title ?? soldTitle ?? record.offering,
              siteOrigin: new URL(request.url).origin,
              modules: course?.modules.filter((m) => !m.draft) ?? [],
              intro: loadWelcomeIntro(record.offering),
            });
            if (problem !== null) await alertPaidButBroken(record, problem);
          })(),
        ]);
        if (kit.status === "rejected") throw kit.reason;
      },
      // Personal Zoom links the refund ends stop working: the buyer's (every verified address of the
      // account) and the household members' (#68, #96; no-op without Zoom registration).
      afterRefunded: async (customer, refund, buyer) => {
        // Durable at once (the deployed records lag); the link is cancelled only if access ended (#68).
        await zoomAfterRefund(customer, refund.offering, loadOffering(refund.offering), buyer);
      },
      writeDispute: async (customer, dispute, opts) => {
        disputed.access = "failing";
        const result = await recordDispute(customer, dispute, opts);
        // Nothing to lift: access is as it should be, only the alert is left.
        disputed.access = result.nothingToLift ? "done" : "recorded";
        return result;
      },
      readDispute: disputeInSource,
      // `dispute`: what stands, not the event at hand. The pause, or its end, at once (the deployed records lag), as after a refund.
      afterDispute: async (customer, dispute, buyer) => {
        await zoomAfterDispute(customer, dispute.offering, loadOffering(dispute.offering), buyer, dispute);
        disputed.access = "done";
      },
      // Essential: a dispute has a deadline. Not delivered on any channel that is set up: Stripe retries.
      alertDispute: async (dispute, closed, payment) => {
        const sent = await sendAlert(disputeAlert(dispute, closed, payment), { priority: "essential" });
        if (!sent.length && alertChannels().length) throw new Error("the dispute alert was not delivered");
      },
      findCheckoutSession: async (paymentIntent) => (await stripe.checkout.sessions.list({ payment_intent: paymentIntent, limit: 1 })).data[0] ?? null,
      listRefunds: (paymentIntent) => stripe.refunds.list({ payment_intent: paymentIntent, limit: 100 }).autoPagingToArray({ limit: 10_000 }),
    });
    // No PII in logs: event, outcome, offering and checkout ids only.
    console.info(`[stripe] ${event.id} ${event.type}: ${outcome.result}${"session" in outcome ? ` ${outcome.offering} ${outcome.session}` : ` (${outcome.reason})`}`);
    return Response.json({ received: true, result: outcome.result });
  } catch (e) {
    const reason = logErrorText(e);
    console.error(`[stripe] ${event.id} ${event.type} failed: ${reason}`);
    const obj = event.data.object as { id?: string; metadata?: Record<string, string> | null };
    if (event.type.startsWith("charge.dispute.")) {
      await sendAlert(
        {
          title: disputed.access === "failing" || disputed.access === "recorded" ? "Payment dispute: access not updated" : "Payment dispute: details not sent",
          details: {
            "Stripe event": `${event.id} (${event.type})`,
            Dispute: obj.id,
            Error: reason,
            "What happens": DISPUTE_NOTE[disputed.access],
          },
        },
        { priority: "essential" }
      );
      return new Response("Could not finish handling the dispute", { status: 500 });
    }
    await sendAlert({
      title: written.what ? `${written.what} recorded, follow-up step failed` : event.type === "charge.refunded" ? "Refund not recorded" : "Payment not recorded",
      details: {
        "Stripe event": `${event.id} (${event.type})`,
        Object: obj.id,
        Offering: obj.metadata?.offering,
        Error: reason,
        "What happens": written.what ? RECORDED_NOTE[written.what] : "Stripe retries for up to 3 days. Find the payment in the Stripe dashboard by this id; the buyer may not have access yet.",
      },
    });
    return new Response("Could not record the enrollment", { status: 500 });
  }
}
