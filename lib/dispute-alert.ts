import type Stripe from "stripe";
import type { Alert } from "@/lib/alerts";
import { formatMoney } from "@/lib/offerings";

/**
 * The owner's alert about a card dispute of one of our payments: opened (`charge.dispute.created`)
 * or decided (`charge.dispute.closed`). Only facts to act on in Stripe, no email address. It changes
 * no record and nobody's access. An inquiry (status `warning_…`) is a question from the bank before a
 * dispute; no money is taken for it.
 */
export type DisputeFacts = Pick<Stripe.Dispute, "id" | "amount" | "currency" | "reason" | "status"> & { evidence_details?: Pick<Stripe.Dispute.EvidenceDetails, "due_by"> | null };

export function disputeAlert(dispute: DisputeFacts, closed: boolean, payment: { offering: string; session: string }): Alert {
  const { status } = dispute;
  const due = dispute.evidence_details?.due_by;
  const open = !closed && status !== "lost" && status !== "won" && status !== "prevented";
  return {
    title: title(status, closed),
    details: {
      Offering: payment.offering,
      Amount: formatMoney(dispute.amount / 100, dispute.currency),
      Reason: dispute.reason.replace(/_/g, " "),
      Status: status.replace(/_/g, " "),
      "Answer by": open && due ? `${new Date(due * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC` : undefined,
      Dispute: dispute.id,
      Checkout: payment.session,
      "What happens": `${open ? "Answer it in the Stripe dashboard (Payments → Disputes). " : ""}The platform changed nothing: the buyer's access and the enrollment record are as they were.`,
    },
  };
}

function title(status: string, closed: boolean): string {
  if (status.startsWith("warning_")) return closed ? "Payment inquiry closed" : "Payment inquiry opened";
  if (status === "won" || status === "lost" || status === "prevented") return `Payment dispute ${status}`;
  return closed ? "Payment dispute closed" : "Payment dispute opened";
}
