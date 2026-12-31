import type { EnrollmentTotal } from "@/lib/enrollment-totals";

/** The numbers at the top of the Enrollments page (lib/enrollment-totals.ts). */
export function EnrollmentTotals({ totals }: { totals: readonly EnrollmentTotal[] }) {
  return (
    <dl className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-5">
      {totals.map(([label, value]) => (
        <div key={label} className="rounded-xl border border-zinc-200 bg-white p-4">
          <dt className="text-xs font-medium text-zinc-500">{label}</dt>
          <dd className="mt-1 text-lg font-semibold text-zinc-900">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
