import Link from "next/link";
import type { OfferingEnrollment } from "@/lib/offerings";

const button =
  "inline-flex justify-center rounded-lg px-5 py-2.5 text-sm font-medium";

/**
 * Enrollment call to action on the public offering page. Payment happens on the checkout page
 * (e.g. a Stripe Payment Link); access is granted by adding the buyer's email to students.yaml.
 */
export function EnrollmentSection({
  offeringSlug,
  enrollment,
}: {
  offeringSlug: string;
  enrollment?: OfferingEnrollment;
}) {
  const signIn = (
    <Link
      href={`/sign-in?redirect_url=${encodeURIComponent(`/offerings/${offeringSlug}`)}`}
      className="inline-flex justify-center text-sm font-medium text-zinc-700 underline-offset-2 hover:text-zinc-900 hover:underline sm:ml-1"
    >
      Already enrolled? Sign in
    </Link>
  );

  let action: React.ReactNode;
  if (enrollment?.status === "open" && enrollment.paymentUrl) {
    action = (
      <a href={enrollment.paymentUrl} rel="noopener" className={`${button} bg-zinc-900 text-white hover:bg-zinc-800`}>
        {enrollment.price ? `Pay & enroll · ${enrollment.price}` : "Pay & enroll"}
      </a>
    );
  } else if (enrollment?.status === "waitlist") {
    action = enrollment.waitlistUrl ? (
      <a href={enrollment.waitlistUrl} rel="noopener" className={`${button} bg-zinc-900 text-white hover:bg-zinc-800`}>
        Join the waitlist
      </a>
    ) : (
      <span className={`${button} bg-zinc-100 text-zinc-600 ring-1 ring-zinc-200`}>Waitlist only</span>
    );
  } else {
    action = (
      <span className={`${button} bg-zinc-100 text-zinc-600 ring-1 ring-zinc-200`}>
        {enrollment?.status === "closed" ? "Enrollment closed" : "Enrollment opens soon"}
      </span>
    );
  }

  return (
    <section className="mt-12 space-y-4 border-t border-zinc-200 pt-10" aria-labelledby="public-offering-cta-heading">
      <h2 id="public-offering-cta-heading" className="text-xl font-semibold text-zinc-900">
        Enrollment
      </h2>
      {enrollment?.price && enrollment.status !== "open" ? (
        <p className="text-sm text-zinc-700">
          <span className="font-medium text-zinc-900">Price </span>
          {enrollment.price}
        </p>
      ) : null}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        {action}
        {signIn}
      </div>
      {enrollment?.note ? <p className="text-sm text-zinc-600">{enrollment.note}</p> : null}
      {enrollment?.status === "open" ? (
        <p className="text-sm text-zinc-600">
          After paying, create an account or sign in with the <strong>same email you used at checkout</strong>.
          Access is usually granted within one business day.
        </p>
      ) : null}
    </section>
  );
}
