import Link from "next/link";
import { PausedAccessNote } from "@/components/PausedAccessNote";
import type { OfferingEnrollment } from "@/lib/offerings";

const button = "inline-flex justify-center rounded-lg px-5 py-2.5 text-sm font-medium";
const primary = `${button} bg-zinc-900 text-white hover:bg-zinc-800`;
const muted = `${button} bg-zinc-100 text-zinc-600 ring-1 ring-zinc-200`;

/** This buyer's price after their discounts (formatted on the server; no rules reach the page). */
export type ViewerPrice = {
  list: string;
  total: string;
  /** `total` in minor units: sent with the form, so checkout never asks for more than the page showed. */
  totalMinor?: number;
  lines: { label: string; saved: string }[];
  /** Codes that applied, carried to checkout. */
  codes: string[];
  invalidCodes: string[];
  /** Too many codes that didn't work in the last hour: the codes entered weren't checked. */
  codeLimit?: boolean;
  /** The codes entered couldn't be checked just now. */
  codesUnchecked?: boolean;
  /** A credit covers the whole price: enrolling needs no payment. */
  free?: boolean;
};

/** Who is viewing, for the platform's own checkout (`enrollment.amount`). */
export type EnrollmentViewer = {
  signedIn: boolean;
  enrolled: boolean;
  paymentsReady: boolean;
  price?: ViewerPrice;
  /** The customer has a mailing list: offer the (unticked) "email me about future classes" box. */
  newsletter?: boolean;
  /** They ticked that box just now, and checkout sent them back to this page: it stays ticked. */
  newsTicked?: boolean;
  /** Signed out, from a link with ?code=…: the codes to keep through sign-in. */
  codes?: string[];
  /** Their access is paused by a payment dispute (lib/paused-access.ts): who to write to, instead of a second "Pay". */
  pausedContact?: string;
};

/**
 * `?code=A&code=B&via=signin` for the page after sign-in (codes are already checked to be letters,
 * digits, - and _). `via` keeps the return from being counted as another link open.
 */
export function codeQuery(codes: readonly string[] | undefined): string {
  return codes?.length ? `?${codes.map((c) => `code=${encodeURIComponent(c)}`).join("&")}&via=signin` : "";
}

const PROBLEMS: Record<string, string> = {
  unavailable: "Payments are not available right now. Please try again later, or contact us.",
  closed: "Enrollment for this class is closed.",
  "no-email": "Your account has no verified email address. Add one in your profile, then try again.",
  preview: "You're previewing as a visitor, so payments are turned off. Switch back to the editor view to pay for real.",
  code: "That discount code isn't valid for your account or this class. Please check it and try again.",
  "code-ended": "A discount code stopped working after you opened this page: it may have ended or been used up. Nothing was charged. The price below is up to date.",
  "price-changed": "The price changed after you opened this page: a discount may have ended or been used up. Nothing was charged. The price below is up to date.",
  "code-limit": "Too many discount codes that didn't work. Please try again in an hour.",
  "rate-limit": "Too many checkout attempts in a short time. Please wait a few minutes and try again.",
  "credit-used": "That credit has already been used. If you think this is a mistake, contact us.",
  "already-paid": "You've already paid for this class. Your access opens within about 15 minutes; if it doesn't, contact us.",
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
  previewing = false,
  signedIn = false,
}: {
  offeringSlug: string;
  enrollment?: OfferingEnrollment;
  viewer?: EnrollmentViewer;
  checkoutProblem?: string;
  /** An editor viewing as a student or visitor: no real payment may start from this page. */
  previewing?: boolean;
  /** Signed in already: no "Already enrolled? Sign in" link. */
  signedIn?: boolean;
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
  let secondary: React.ReactNode = signedIn || viewer?.signedIn ? null : signIn;
  let after: React.ReactNode = null;

  if (platformCheckout) {
    if (viewer?.enrolled) {
      action = (
        <Link href={`/offerings/${offeringSlug}`} className={primary}>
          You&apos;re enrolled · Open the class
        </Link>
      );
      secondary = null;
    } else if (viewer?.pausedContact) {
      action = <PausedAccessNote contact={viewer.pausedContact} />;
      secondary = null;
    } else if (!viewer?.paymentsReady) {
      action = <span className={muted}>Enrollment opens soon</span>;
    } else if (!viewer.signedIn) {
      action = (
        <Link href={signInHref(`/p/${offeringSlug}${codeQuery(viewer.codes)}`)} className={primary}>
          Sign in to enroll · {enrollment.price}
        </Link>
      );
      after = (
        <p className="text-sm text-zinc-600">
          Sign in or create an account first, so the class is added to your account as soon as you pay. Your
          price, with any discount you qualify for or a discount code, is shown after you sign in.
          {viewer.codes?.length ? (
            <>
              {" "}
              Your discount code <strong>{viewer.codes.join(", ")}</strong> will be applied after you sign in.
            </>
          ) : null}
        </p>
      );
      secondary = null;
    } else {
      const price = viewer.price;
      const discounted = Boolean(price && price.lines.length);
      action = (
        <form action={`/p/${offeringSlug}/checkout`} method="post">
          {price?.codes.map((c) => <input key={c} type="hidden" name="codes" value={c} />)}
          {price?.totalMinor !== undefined ? <input type="hidden" name="shown" value={price.totalMinor} /> : null}
          <button type="submit" className={primary}>
            {price?.free ? "Enroll with your credit" : price ? `Pay & enroll · ${price.total}` : label}
          </button>
          {viewer.newsletter ? (
            // Unticked unless this buyer ticked it: buying a class is not consent to a mailing list.
            <label className="mt-3 flex items-start gap-2 text-sm text-zinc-700">
              <input type="checkbox" name="news" value="1" defaultChecked={viewer.newsTicked} className="mt-0.5" />
              <span>Also email me about future classes and new courses. You get this class&apos;s emails either way; unsubscribe from the news at any time.</span>
            </label>
          ) : null}
        </form>
      );
      after = (
        <>
          {discounted && price ? (
            <div className="rounded-lg border border-zinc-200 bg-white px-4 py-3 text-sm text-zinc-700" data-price-breakdown>
              <p>
                <span className="text-zinc-500">Price </span>
                <s>{price.list}</s> <strong className="text-zinc-900">{price.total}</strong>
              </p>
              <ul className="mt-1 space-y-0.5">
                {price.lines.map((l, i) => (
                  <li key={`${i}-${l.label}`}>
                    {l.label}: −{l.saved}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {price?.codeLimit || price?.codesUnchecked || price?.invalidCodes.length ? (
            <p role="alert" className="text-sm text-amber-900">
              {price.codeLimit ? PROBLEMS["code-limit"] : price.codesUnchecked ? "Discount codes couldn't be checked just now. Please try again in a minute." : PROBLEMS.code}
            </p>
          ) : null}
          <form method="get" action={`/p/${offeringSlug}`} className="flex max-w-sm gap-2" aria-label="Discount code">
            {price?.codes.map((c) => <input key={c} type="hidden" name="code" value={c} />)}
            {/* Typed, not a link: not counted as a code-link open (lib/code-link-visit.ts). */}
            <input type="hidden" name="via" value="apply" />
            <label htmlFor="discount-code" className="sr-only">
              Discount code
            </label>
            <input
              id="discount-code"
              name="code"
              autoComplete="off"
              autoCapitalize="characters"
              placeholder="Discount code"
              className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm"
            />
            <button type="submit" className="rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-50">
              Apply
            </button>
          </form>
          <p className="text-sm text-zinc-600">
            You&apos;ll pay on Stripe&apos;s secure checkout. The class is added to your account right after payment.
          </p>
        </>
      );
      secondary = null;
    }
  } else if (enrollment?.status === "open" && enrollment.paymentUrl) {
    // An external link never reaches our checkout route, so preview mode disables it here.
    action = previewing ? (
      <span aria-disabled="true" className={`${primary} cursor-not-allowed opacity-60`} title={PROBLEMS.preview}>
        {label}
      </span>
    ) : (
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
      // Before dates and a price are announced; the page's "notify me" form follows right below.
      <span className={muted}>Enrollment opens soon</span>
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
