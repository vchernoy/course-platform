import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isPublicOfferingLanding, loadOffering } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";

type Props = { params: Promise<{ offeringSlug: string }> };

export const metadata: Metadata = { title: "Thank you", robots: { index: false, follow: false } };

/**
 * Where a payment link redirects after checkout (Stripe Payment Link → "After payment" →
 * "Don't show confirmation page" → https://<site>/p/<slug>/thanks). Same visibility as /p/<slug>.
 */
export default async function EnrollmentThanksPage({ params }: Props) {
  const { offeringSlug } = await params;
  if (!isSafeSlug(offeringSlug)) notFound();
  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    notFound();
  }
  if (!isPublicOfferingLanding(offering)) notFound();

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
