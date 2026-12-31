import type { EnrollmentStatus } from "@/lib/enrollments-report";

const STATUS: Record<EnrollmentStatus, { label: string; className: string }> = {
  active: { label: "Active", className: "bg-emerald-50 text-emerald-900 border-emerald-200" },
  expired: { label: "Expired", className: "bg-zinc-100 text-zinc-700 border-zinc-200" },
  refunded: { label: "Refunded", className: "bg-amber-50 text-amber-900 border-amber-200" },
  disputed: { label: "Payment disputed", className: "bg-red-50 text-red-900 border-red-200" },
};

/** The status of a payment, or of a student added by hand. */
export function StatusBadge({ status }: { status: EnrollmentStatus }) {
  const s = STATUS[status];
  return <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${s.className}`}>{s.label}</span>;
}
