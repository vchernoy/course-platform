import { publicSitePath } from "@/lib/site-mount";
import {
  isPublicOfferingLanding,
  offeringReleased,
  type OfferingEnrollment,
  type OfferingMeta,
  type OfferingSalesPage,
} from "@/lib/offerings";

/**
 * What the 403 page of a course (app/forbidden.tsx) offers a signed-in person who isn't enrolled:
 * the course's sales page and whether they could buy or enroll right now. The sales page is the
 * site page named by `salesPage` in offering.yaml when this viewer may open it, else the course's
 * own `/p/<slug>` when everyone may open that.
 */
export type OfferingNextStep = {
  /** The sales page: a site page this viewer may read now, or `/p/<slug>` (public or unlisted, not a draft, open). */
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

/** The address of a site page: `/s/<site>` for its home page, else `/s/<site>/<page>`. */
export function sitePageHref({ site, page }: OfferingSalesPage): string {
  return publicSitePath(site, page);
}

/**
 * The next step with `salesPage` taken into account. `salesPageReadable` answers, with the site
 * page route's own check, whether this viewer may read that page now (not 404, not locked). Only
 * for an offering that is open (not a draft, not before `opensAt`). If the page isn't readable,
 * the `/p/<slug>` rule decides. "Open for enrollment" follows the offering, as on `/p/<slug>`:
 * checkout runs only when that page is open to everyone.
 */
export async function offeringNextStepWithSalesPage(
  offeringSlug: string,
  offering: OfferingMeta,
  paymentsReady: boolean,
  salesPageReadable: (salesPage: OfferingSalesPage) => Promise<boolean>,
  nowMs: number = Date.now()
): Promise<OfferingNextStep | null> {
  const sp = offering.salesPage;
  if (sp && offeringReleased(offering, nowMs) && (await salesPageReadable(sp))) {
    return {
      href: sitePageHref(sp),
      enrollmentOpen: isPublicOfferingLanding(offering, nowMs) && purchaseOpenNow(offering.enrollment, paymentsReady),
    };
  }
  return offeringNextStep(offeringSlug, offering, paymentsReady, nowMs);
}
