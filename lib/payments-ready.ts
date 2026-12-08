import { customerOfOffering } from "@/lib/content-roots";
import { enrollmentsWritable } from "@/lib/enrollment-writer";
import { stripeCheckoutConfigured } from "@/lib/stripe";

/**
 * The platform's own checkout can take a payment for this offering: Stripe is set up and the
 * offering's customer has somewhere to record enrollments. The sales page shows "Enrollment opens
 * soon" instead of "Pay & enroll" otherwise.
 */
export function platformPaymentsReady(offeringSlug: string): boolean {
  const customer = customerOfOffering(offeringSlug);
  return stripeCheckoutConfigured() && Boolean(customer && enrollmentsWritable(customer));
}
