import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isPublicOfferingLanding, loadOffering, type OfferingMeta } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";
import { canAccessOfferingNow, getCurrentUserEmail } from "@/lib/authz";

type Props = { params: Promise<{ offeringSlug: string }>; searchParams: Promise<{ status?: string | string[] }> };

export const metadata: Metadata = { title: "Thank you", robots: { index: false, follow: false } };

/** The course, or undefined while it can't be loaded: it doesn't exist, or its file has a mistake. */
function readableOffering(slug: string): OfferingMeta | undefined {
  try {
    return loadOffering(slug);
  } catch {
    return undefined;
  }
}

/**
 * After checkout. Same visibility as /p/<slug>.
 * - Platform checkout: /p/<slug>/checkout/return confirms the payment with Stripe and redirects here
 *   with ?status=enrolled (or processing / unknown). A buyer also gets an answer while the course's
 *   file has a mistake (#493).
 * - Payment link: Stripe Payment Link → "After payment" → "Don't show confirmation page" →
 *   https://<site>/p/<slug>/thanks (no status): access is added by hand.
 */
export default async function EnrollmentThanksPage({ params, searchParams }: Props) {
  const { offeringSlug } = await params;
  const statusParam = (await searchParams).status;
  const status = typeof statusParam === "string" ? statusParam : undefined;
  if (!isSafeSlug(offeringSlug)) notFound();
  const offering = readableOffering(offeringSlug);
  if (offering && !isPublicOfferingLanding(offering)) notFound();
  const enrolled = status === "enrolled" && (await canAccessOfferingNow(await getCurrentUserEmail(), offeringSlug));

  const secondary = "inline-flex rounded-lg px-5 py-2.5 text-sm font-medium text-zinc-700 ring-1 ring-zinc-300 hover:bg-zinc-50";
  const primary = "inline-flex rounded-lg bg-zinc-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-zinc-800";

  if (!offering) {
    // Only the buyer hears of it: for anyone else the course isn't there.
    if (!enrolled) notFound();
    return (
      <main className="mx-auto max-w-2xl px-6 py-12">
        <h1 className="text-3xl font-bold tracking-tight text-zinc-900">You&apos;re enrolled!</h1>
        <p className="mt-4 text-base leading-relaxed text-zinc-700">
          Thank you. Your payment was received, and Stripe emails you a receipt. The class can&apos;t be opened right now
          because of a mistake on our side. It appears on your dashboard as soon as we correct it.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/dashboard" className={primary}>
            My dashboard
          </Link>
        </div>
      </main>
    );
  }

  if (enrolled) {
    return (
      <main className="mx-auto max-w-2xl px-6 py-12">
        <h1 className="text-3xl font-bold tracking-tight text-zinc-900">You&apos;re enrolled!</h1>
        <p className="mt-4 text-base leading-relaxed text-zinc-700">
          Thank you. Your payment for <strong>{offering.title}</strong> was received, and the class is now on your
          account. Stripe emails you a receipt.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href={`/offerings/${offeringSlug}`} className={primary}>
            Open the class
          </Link>
          <Link href="/dashboard" className={secondary}>
            My dashboard
          </Link>
        </div>
      </main>
    );
  }

  if (status === "processing" || status === "enrolled" || status === "unknown") {
    return (
      <main className="mx-auto max-w-2xl px-6 py-12">
        <h1 className="text-3xl font-bold tracking-tight text-zinc-900">Thank you!</h1>
        <p className="mt-4 text-base leading-relaxed text-zinc-700">
          {status === "processing"
            ? "Your payment is still being processed by the payment provider. The class appears on your dashboard as soon as it completes."
            : "We could not confirm your payment on this page. If you paid, the class appears on your dashboard within a few minutes."}{" "}
          If it doesn&apos;t, reply to your Stripe receipt and we&apos;ll sort it out.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link href="/dashboard" className={primary}>
            My dashboard
          </Link>
          <Link href={`/p/${offeringSlug}`} className={secondary}>
            Back to the class page
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-12">
      <h1 className="text-3xl font-bold tracking-tight text-zinc-900">Thank you!</h1>
      <p className="mt-4 text-base leading-relaxed text-zinc-700">
        Your payment for <strong>{offering.title}</strong> was received.
      </p>
      <ol className="mt-6 list-decimal space-y-2 pl-5 text-zinc-700">
        <li>
          We add your email to the class, usually within one business day.
        </li>
        <li>
          Then sign in (or create an account) with the <strong>same email you used at checkout</strong>.
        </li>
        <li>The class appears on your dashboard.</li>
      </ol>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link href="/dashboard" className="inline-flex rounded-lg bg-zinc-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-zinc-800">
          Go to my dashboard
        </Link>
        <Link href={`/p/${offeringSlug}`} className="inline-flex rounded-lg px-5 py-2.5 text-sm font-medium text-zinc-700 ring-1 ring-zinc-300 hover:bg-zinc-50">
          Back to the class page
        </Link>
      </div>
    </main>
  );
}
