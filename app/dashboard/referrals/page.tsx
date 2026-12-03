import Link from "next/link";
import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { listCustomerIds, customerOfOffering } from "@/lib/content-roots";
import { loadAllEnrollmentRecords } from "@/lib/enrollment-records";
import { formatMoney, isPublicOfferingLanding, listOfferingSlugs, loadOffering, offeringReleased } from "@/lib/offerings";
import { requestOrigin } from "@/lib/request-origin";
import { referralCode, referralReport, referralSecret, REFERRAL_HOLD_DAYS, type ReferralRow } from "@/lib/referrals";

export const metadata: Metadata = { title: "Share a course", robots: { index: false, follow: false } };

function money(byCur: Record<string, number>): string {
  const parts = Object.entries(byCur).map(([cur, minor]) => formatMoney(minor / 100, cur));
  return parts.length ? parts.join(" + ") : "—";
}

/**
 * "Share a course" (#24): each signed-in user's own referral link for every course that's open for
 * enrollment, and how many people paid through their links. Only counts: never who bought.
 */
export default async function ReferralsPage() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/dashboard/referrals");
  const secret = referralSecret();
  const code = secret ? referralCode(secret, userId) : null;
  const origin = await requestOrigin();

  const courses = listOfferingSlugs().flatMap((slug) => {
    try {
      const o = loadOffering(slug);
      // Listed publicly (not unlisted), released, and sold through platform checkout: the only flow
      // that carries the referral to the payment.
      const listed = o.visibility === "public" && isPublicOfferingLanding(o) && offeringReleased(o);
      return listed && o.enrollment?.status === "open" && o.enrollment.amount !== undefined ? [{ slug, title: o.title }] : [];
    } catch {
      return [];
    }
  });

  const mine = new Map<string, ReferralRow>();
  for (const customer of listCustomerIds()) {
    for (const row of referralReport(loadAllEnrollmentRecords(customer))) if (row.referrer === userId) mine.set(row.offering, row);
  }
  const titleOf = (slug: string) => {
    try {
      return customerOfOffering(slug) ? loadOffering(slug).title : slug;
    } catch {
      return slug;
    }
  };

  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <p className="text-sm text-zinc-500">
        <Link href="/dashboard" className="underline-offset-2 hover:underline">
          Dashboard
        </Link>{" "}
        / Share a course
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">Share a course</h1>
      <p className="mt-2 text-sm text-zinc-700">
        Your own link to each course. When someone new opens it and enrolls within 30 days, the purchase is counted as your referral.
      </p>
      <p className="mt-2 text-sm text-zinc-700">
        If you get anything for referrals, say so when you share the link (for example, &ldquo;I may get a reward if you sign up&rdquo;).
      </p>

      {!code ? (
        <p className="mt-6 text-sm text-red-700">Referral links aren&apos;t set up on this site yet.</p>
      ) : courses.length === 0 ? (
        <p className="mt-6 text-sm text-zinc-600">No course is open for enrollment right now.</p>
      ) : (
        <ul className="mt-6 space-y-4">
          {courses.map((c) => {
            const link = `${origin}/p/${c.slug}?ref=${code}`;
            return (
              <li key={c.slug} className="rounded-lg border border-zinc-200 bg-white p-4">
                <p className="font-medium text-zinc-900">{c.title}</p>
                <label className="mt-2 block text-xs text-zinc-600" htmlFor={`ref-${c.slug}`}>
                  Your link
                </label>
                <input id={`ref-${c.slug}`} readOnly value={link} className="mt-1 w-full rounded border border-zinc-300 bg-zinc-50 px-2 py-1 font-mono text-xs" />
              </li>
            );
          })}
        </ul>
      )}

      <h2 className="mt-10 text-lg font-semibold text-zinc-900">Your referrals</h2>
      {mine.size === 0 ? (
        <p className="mt-2 text-sm text-zinc-600">None yet.</p>
      ) : (
        <table className="mt-3 w-full text-left text-sm">
          <thead className="text-xs text-zinc-500">
            <tr>
              <th className="py-1 pr-4 font-medium">Course</th>
              <th className="py-1 pr-4 font-medium">Paid</th>
              <th className="py-1 pr-4 font-medium">Past {REFERRAL_HOLD_DAYS} days</th>
              <th className="py-1 font-medium">They paid</th>
            </tr>
          </thead>
          <tbody>
            {[...mine.values()].map((r) => (
              <tr key={r.offering} className="border-t border-zinc-200">
                <td className="py-2 pr-4">{titleOf(r.offering)}</td>
                <td className="py-2 pr-4">{r.paid}</td>
                <td className="py-2 pr-4">{r.settled}</td>
                <td className="py-2">{money(r.amountMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-3 text-xs text-zinc-500">
        A purchase counts once it&apos;s past the {REFERRAL_HOLD_DAYS}-day refund window. New purchases show here within about 15 minutes.
      </p>
    </main>
  );
}
