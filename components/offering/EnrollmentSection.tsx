import Link from "next/link";
import type { OfferingEnrollment } from "@/lib/offerings";

const button = "inline-flex justify-center rounded-lg px-5 py-2.5 text-sm font-medium";
const primary = `${button} bg-zinc-900 text-white hover:bg-zinc-800`;
const muted = `${button} bg-zinc-100 text-zinc-600 ring-1 ring-zinc-200`;

/** Who is viewing, for the platform's own checkout (`enrollment.amount`). */
export type EnrollmentViewer = { signedIn: boolean; enrolled: boolean; paymentsReady: boolean };

const PROBLEMS: Record<string, string> = {
  unavailable: "Payments are not available right now. Please try again later, or contact us.",
  closed: "Enrollment for this class is closed.",
  "no-email": "Your account has no verified email address. Add one in your profile, then try again.",
};

/**
 * Enrollment call to action on the public offering page.
 * - Platform checkout (`amount`): sign in, then "Pay & enroll" posts to /p/<slug>/checkout, which
 *   opens Stripe Checkout; access is recorded automatically after payment.
 * - Payment link (`paymentUrl`): opens the link; the owner adds the buyer to students.yaml by hand.
 */
export function EnrollmentSection({
  offeringSlug,
  enrollment,
  viewer,
  checkoutProblem,
}: {
  offeringSlug: string;
  enrollment?: OfferingEnrollment;
  viewer?: EnrollmentViewer;
  checkoutProblem?: string;
}) {
  const platformCheckout = enrollment?.status === "open" && enrollment.amount !== undefined;
  const label = enrollment?.price ? `Pay & enroll · ${enrollment.price}` : "Pay & enroll";
  const signInHref = (to: string) => `/sign-in?redirect_url=${encodeURIComponent(to)}`;

  const signIn = (
    <Link
      href={signInHref(`/offerings/${offeringSlug}`)}
      className="inline-flex justify-center text-sm font-medium text-zinc-700 underline-offset-2 hover:text-zinc-900 hover:underline sm:ml-1"
    >
      Already enrolled? Sign in
    </Link>
  );

  let action: React.ReactNode;
  let secondary: React.ReactNode = signIn;
  let after: React.ReactNode = null;

  if (platformCheckout) {
    if (viewer?.enrolled) {
      action = (
        <Link href={`/offerings/${offeringSlug}`} className={primary}>
          You&apos;re enrolled · Open the class
        </Link>
      );
      secondary = null;
    } else if (!viewer?.paymentsReady) {
      action = <span className={muted}>Enrollment opens soon</span>;
    } else if (!viewer.signedIn) {
      action = (
        <Link href={signInHref(`/p/${offeringSlug}`)} className={primary}>
          Sign in to enroll · {enrollment.price}
        </Link>
      );
      after = (
        <p className="text-sm text-zinc-600">
          Sign in or create an account first, so the class is added to your account as soon as you pay.
        </p>
      );
      secondary = null;
    } else {
      action = (
        <form action={`/p/${offeringSlug}/checkout`} method="post">
          <button type="submit" className={primary}>
            {label}
          </button>
        </form>
      );
      after = (
        <p className="text-sm text-zinc-600">
          You&apos;ll pay on Stripe&apos;s secure checkout. The class is added to your account right after payment.
        </p>
      );
      secondary = null;
    }
  } else if (enrollment?.status === "open" && enrollment.paymentUrl) {
    action = (
      <a href={enrollment.paymentUrl} rel="noopener" className={primary}>
        {label}
      </a>
    );
    after = (
      <p className="text-sm text-zinc-600">
        After paying, create an account or sign in with the <strong>same email you used at checkout</strong>.
        Access is usually granted within one business day.
      </p>
    );
  } else if (enrollment?.status === "waitlist") {
    action = enrollment.waitlistUrl ? (
      <a href={enrollment.waitlistUrl} rel="noopener" className={primary}>
        Join the waitlist
      </a>
    ) : (
      <span className={muted}>Waitlist only</span>
    );
  } else {
    action = <span className={muted}>{enrollment?.status === "closed" ? "Enrollment closed" : "Enrollment opens soon"}</span>;
  }

  const problem = checkoutProblem ? PROBLEMS[checkoutProblem] : undefined;

  return (
    <section className="mt-12 space-y-4 border-t border-zinc-200 pt-10" aria-labelledby="public-offering-cta-heading">
      <h2 id="public-offering-cta-heading" className="text-xl font-semibold text-zinc-900">
        Enrollment
      </h2>
      {problem ? (
        <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          {problem}
        </p>
      ) : null}
      {enrollment?.price && enrollment.status !== "open" ? (
        <p className="text-sm text-zinc-700">
          <span className="font-medium text-zinc-900">Price </span>
          {enrollment.price}
        </p>
      ) : null}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        {action}
        {secondary}
      </div>
      {enrollment?.note ? <p className="text-sm text-zinc-600">{enrollment.note}</p> : null}
      {after}
    </section>
  );
}
