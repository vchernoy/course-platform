import { isPublicOfferingLanding, type OfferingEnrollment, type OfferingMeta } from "@/lib/offerings";

/**
 * What the 403 page of a course (app/forbidden.tsx) offers a signed-in person who isn't enrolled:
 * the course's own sales page (`/p/<slug>`), only when everyone may open it, and whether they could
 * buy or enroll there right now. Sites have no structured link to an offering, so only the sales
 * page is offered.
 */
export type OfferingNextStep = {
  /** The sales page; anyone may open it (public or unlisted, not a draft, open). */
  href: string;
  /** Paying or enrolling on that page is possible right now (same rule as the page's button). */
  enrollmentOpen: boolean;
};

/**
 * Whether the sales page's enrollment button lets a signed-in, not-enrolled buyer pay now. Mirrors
 * components/offering/EnrollmentSection.tsx: platform checkout (`amount`) needs payments set up
 * (`paymentsReady`, as the page computes it), a payment link (`paymentUrl`) needs only status open.
 * Waitlist, closed or no enrollment: no.
 */
export function purchaseOpenNow(enrollment: OfferingEnrollment | undefined, paymentsReady: boolean): boolean {
  if (enrollment?.status !== "open") return false;
  if (enrollment.amount !== undefined) return paymentsReady;
  return Boolean(enrollment.paymentUrl);
}

/**
 * The next step for this offering, or null when its sales page isn't open to everyone (private,
 * draft, not yet open). Uses the landing's own visibility rule (isPublicOfferingLanding), never the
 * team's preview, so nothing hidden is revealed.
 */
export function offeringNextStep(
  offeringSlug: string,
  offering: OfferingMeta,
  paymentsReady: boolean,
  nowMs: number = Date.now()
): OfferingNextStep | null {
  if (!isPublicOfferingLanding(offering, nowMs)) return null;
  return { href: `/p/${offeringSlug}`, enrollmentOpen: purchaseOpenNow(offering.enrollment, paymentsReady) };
}
