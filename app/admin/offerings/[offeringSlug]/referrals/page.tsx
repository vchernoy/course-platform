import Link from "next/link";
import type { Metadata } from "next";
import { clerkClient } from "@clerk/nextjs/server";
import { forbidden, notFound } from "next/navigation";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { loadAllEnrollmentRecords } from "@/lib/enrollment-records";
import { formatMoney, loadOffering } from "@/lib/offerings";
import { referralReport, REFERRAL_HOLD_DAYS } from "@/lib/referrals";
import { isSafeSlug } from "@/lib/slug";

type Props = { params: Promise<{ offeringSlug: string }> };

export const metadata: Metadata = { title: "Referrals · Admin", robots: { index: false, follow: false } };

function money(byCur: Record<string, number>): string {
  const parts = Object.entries(byCur).map(([cur, minor]) => formatMoney(minor / 100, cur));
  return parts.length ? parts.join(" + ") : "—";
}

/** Owners: paid referrals of this offering per referrer (#24), for working out rewards by hand. */
export default async function AdminReferralsPage({ params }: Props) {
  const { offeringSlug } = await params;
  if (!isSafeSlug(offeringSlug)) notFound();
  if (!canAdminSeeEnrollments(await getCurrentUserEmail(), offeringSlug)) forbidden();
  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    notFound();
  }
  const customer = customerOfOffering(offeringSlug);
  if (!customer) notFound();
  const rows = referralReport(loadAllEnrollmentRecords(customer)).filter((r) => r.offering === offeringSlug);

  const emails = new Map<string, string>();
  if (rows.length) {
    try {
      const { data } = await (await clerkClient()).users.getUserList({ userId: rows.map((r) => r.referrer), limit: 500 });
      for (const u of data) if (u.primaryEmailAddress) emails.set(u.id, u.primaryEmailAddress.emailAddress);
    } catch {
      // Clerk unreachable: show the user ids.
    }
  }

  return (
    <main>
      <p className="text-sm text-zinc-500">
        <Link href={`/admin/offerings/${offeringSlug}`} className="underline-offset-2 hover:underline">
          {offering.title}
        </Link>{" "}
        / Referrals
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">Referrals</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        Purchases made through someone&apos;s referral link (Dashboard → Share a course). Self-referrals and buyers who were students
        before aren&apos;t counted. &ldquo;Settled&rdquo; ones are past the {REFERRAL_HOLD_DAYS}-day refund window. Rewards are paid by hand.
      </p>
      {rows.length === 0 ? (
        <p className="mt-6 text-sm text-zinc-600">No referrals yet.</p>
      ) : (
        <table className="mt-6 w-full text-left text-sm">
          <thead className="text-xs text-zinc-500">
            <tr>
              <th className="py-1 pr-4 font-medium">Referrer</th>
              <th className="py-1 pr-4 font-medium">Paid</th>
              <th className="py-1 pr-4 font-medium">Refunded</th>
              <th className="py-1 pr-4 font-medium">Paid amount</th>
              <th className="py-1 pr-4 font-medium">Settled</th>
              <th className="py-1 font-medium">Settled amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.referrer} className="border-t border-zinc-200">
                <td className="py-2 pr-4">{emails.get(r.referrer) ?? r.referrer}</td>
                <td className="py-2 pr-4">{r.paid}</td>
                <td className="py-2 pr-4">{r.refunded}</td>
                <td className="py-2 pr-4">{money(r.amountMinor)}</td>
                <td className="py-2 pr-4">{r.settled}</td>
                <td className="py-2">{money(r.settledAmountMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
