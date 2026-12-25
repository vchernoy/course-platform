import type Stripe from "stripe";
import type { Alert } from "@/lib/alerts";
import type { DisputeState } from "@/lib/disputes";
import { formatMoney } from "@/lib/offerings";

/**
 * The owner's alert about a card dispute of one of our payments: opened (`charge.dispute.created`,
 * or `charge.dispute.funds_withdrawn` for an inquiry that became one) or decided (`charge.dispute.closed`). Only facts to act on in Stripe, and what the platform did
 * about access (lib/disputes.ts); no email address. An inquiry (status `warning_…`) is a question from
 * the bank before a dispute; no money is taken for it and access stays.
 */
export type DisputeFacts = Pick<Stripe.Dispute, "id" | "amount" | "currency" | "reason" | "status"> & { evidence_details?: Pick<Stripe.Dispute.EvidenceDetails, "due_by"> | null };

/** The payment, and what stands for its access: null when this event did nothing to it (an inquiry, a course no longer here). */
export type DisputedPayment = { offering: string; session: string; access: DisputeState | null };

/** Access given separately from the payment doesn't follow it, after a refund neither. */
const BY_HAND = " Access you moved to another email or extended by hand stays open: if it should end too, close it in Admin → the course → Enrollments → Student access.";
const ACCESS: Record<DisputeState, string> = {
  open: "Access to the course is paused for the buyer and the household members on this payment, unless they have another way in. It comes back by itself if you win the dispute. To let someone in anyway, give them access in Admin → the course → Enrollments." + BY_HAND,
  won: "Any pause this dispute caused is over, and access is given back for the buyer and the household members on this payment, unless the payment was refunded or another dispute of it is open or lost.",
  lost: "Access to the course is closed for the buyer and the household members on this payment, as after a full refund, unless they have another way in." + BY_HAND,
};
const TIMING = " Course pages follow with the next deploy (about 15 minutes); a fresh buyer's pass and personal Zoom links at once.";

export function disputeAlert(dispute: DisputeFacts, closed: boolean, payment: DisputedPayment): Alert {
  const { status } = dispute;
  const due = dispute.evidence_details?.due_by;
  const open = !closed && status !== "lost" && status !== "won" && status !== "prevented";
  return {
    title: title(status, closed, payment.access),
    details: {
      Offering: payment.offering,
      Amount: formatMoney(dispute.amount / 100, dispute.currency),
      Reason: dispute.reason.replace(/_/g, " "),
      Status: status.replace(/_/g, " "),
      "Answer by": open && due ? `${new Date(due * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC` : undefined,
      Dispute: dispute.id,
      Checkout: payment.session,
      "What happens": `${open ? "Answer it in the Stripe dashboard (Payments → Disputes). " : ""}${payment.access ? ACCESS[payment.access] + TIMING : "The platform changed nothing: the buyer's access and the enrollment record are as they were."}`,
    },
  };
}

function title(status: string, closed: boolean, access: DisputedPayment["access"]): string {
  // The money of an inquiry was taken: a dispute, whatever its status still says.
  if (!closed && access === "open") return "Payment dispute opened";
  if (status.startsWith("warning_")) return closed ? "Payment inquiry closed" : "Payment inquiry opened";
  if (status === "won" || status === "lost" || status === "prevented") return `Payment dispute ${status}`;
  return closed ? "Payment dispute closed" : "Payment dispute opened";
}
