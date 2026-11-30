import Link from "next/link";
import type { Metadata } from "next";
import { forbidden, notFound } from "next/navigation";
import { canAdminSeeEnrollments } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { loadAllEnrollmentRecords } from "@/lib/enrollment-records";
import { enrollmentReport, type EnrollmentStatus } from "@/lib/enrollments-report";
import { formatMoney, loadOffering } from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";
import { loadManualStudentsForCustomer, todayUtc } from "@/lib/students";

type Props = { params: Promise<{ offeringSlug: string }> };

export const metadata: Metadata = { title: "Enrollments · Admin", robots: { index: false, follow: false } };

const STATUS: Record<EnrollmentStatus, { label: string; className: string }> = {
  active: { label: "Active", className: "bg-emerald-50 text-emerald-900 border-emerald-200" },
  expired: { label: "Expired", className: "bg-zinc-100 text-zinc-700 border-zinc-200" },
  refunded: { label: "Refunded", className: "bg-amber-50 text-amber-900 border-amber-200" },
};

function Badge({ status }: { status: EnrollmentStatus }) {
  const s = STATUS[status];
  return <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${s.className}`}>{s.label}</span>;
}

/** Owners only: who bought this offering, for how much, with which discounts; refunds; manual students. */
export default async function AdminEnrollmentsPage({ params }: Props) {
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

  const report = enrollmentReport(offeringSlug, loadAllEnrollmentRecords(customer), loadManualStudentsForCustomer(customer), todayUtc());
  const money = (minor: number | undefined, currency = "usd") => (minor === undefined ? "—" : formatMoney(minor / 100, currency));
  const revenue = Object.entries(report.revenue).map(([c, m]) => money(m, c)).join(" + ") || "—";

  return (
    <main>
      <p className="text-sm text-zinc-500">
        <Link href={`/admin/offerings/${offeringSlug}`} className="underline-offset-2 hover:underline">
          {offering.title}
        </Link>{" "}
        / Enrollments
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">Enrollments</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        Paid checkouts recorded by the Stripe webhook (<code>config/enrollments/</code>), refunds (
        <code>config/refunds/</code>) and students added by hand (<code>students.yaml</code>). New payments appear after the next
        deploy, about 15 minutes. Only owners can see this page.
      </p>

      <dl className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-5">
        {[
          ["Paid, active", report.counts.active],
          ["Paid, expired", report.counts.expired],
          ["Refunded", report.counts.refunded],
          ["Added by hand", report.counts.manualActive],
          ["Revenue (net of refunds)", revenue],
        ].map(([label, value]) => (
          <div key={String(label)} className="rounded-xl border border-zinc-200 bg-white p-4">
            <dt className="text-xs font-medium text-zinc-500">{label}</dt>
            <dd className="mt-1 text-lg font-semibold text-zinc-900">{value}</dd>
          </div>
        ))}
      </dl>

      <section className="mt-10">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="text-lg font-semibold text-zinc-900">Payments ({report.paid.length})</h2>
          {report.paid.length ? (
            <a href={`/admin/offerings/${offeringSlug}/enrollments/csv`} className="text-sm font-medium text-zinc-700 underline-offset-2 hover:underline">
              Download CSV
            </a>
          ) : null}
        </div>
        {report.paid.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-600">No payments yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-xl border border-zinc-200 bg-white">
            <table className="min-w-full text-left text-sm" data-enrollments="paid">
              <thead className="border-b border-zinc-200 bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500">
                <tr>
                  {["Buyer", "Paid", "Amount", "Discounts", "Access until", "Status"].map((h) => (
                    <th key={h} className="px-3 py-2 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {report.paid.map((r) => (
                  <tr key={r.stripeSession} className={r.status === "refunded" ? "text-zinc-500" : ""}>
                    <td className="px-3 py-2">
                      <div className="font-medium text-zinc-900">{r.email}</div>
                      {r.name ? <div className="text-xs text-zinc-500">{r.name}</div> : null}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{r.paidAt.slice(0, 10)}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {money(r.amount, r.currency)}
                      {r.listAmount !== undefined && r.listAmount !== r.amount ? (
                        <span className="ml-1 text-xs text-zinc-500 line-through">{money(r.listAmount, r.currency)}</span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {r.discounts.length ? r.discounts.join(", ") : "—"}
                      {r.codes.length ? <div className="text-zinc-500">codes: {r.codes.join(", ")}</div> : null}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{r.until ?? "no end"}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <Badge status={r.status} />
                      {r.refundedAt ? <div className="mt-1 text-xs">{r.refundedAt.slice(0, 10)}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="mt-10">
        <h2 className="text-lg font-semibold text-zinc-900">Added by hand ({report.manual.length})</h2>
        {report.manual.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-600">Nobody in students.yaml for this offering.</p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white text-sm" data-enrollments="manual">
            {report.manual.map((m) => (
              <li key={m.email} className="flex items-center justify-between gap-4 px-3 py-2">
                <span className="text-zinc-900">{m.email}</span>
                <span className="flex items-center gap-3 text-zinc-600">
                  {m.until ? `until ${m.until}` : "no end"}
                  <Badge status={m.status} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
