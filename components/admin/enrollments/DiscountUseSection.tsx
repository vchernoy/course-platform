import type { EnrollmentReport } from "@/lib/enrollments-report";
import { moneySumText } from "@/lib/money-text";

/** How many payments used each discount, and how much it gave off; nothing when none was used. */
export function DiscountUseSection({ discounts }: { discounts: EnrollmentReport["byDiscount"] }) {
  if (!discounts.length) return null;
  return (
    <section className="mt-10">
      <h2 className="text-lg font-semibold text-zinc-900">By discount</h2>
      <table className="mt-3 text-sm" data-by-discount>
        <thead className="text-xs uppercase tracking-wide text-zinc-500">
          <tr>
            {["Discount (stacked ones together)", "Payments", "Given off"].map((h) => (
              <th key={h} className="px-3 py-1 text-left font-medium">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {discounts.map((d) => (
            <tr key={d.id}>
              <td className="px-3 py-1 text-zinc-900">{d.id}</td>
              <td className="px-3 py-1">{d.payments}</td>
              <td className="px-3 py-1">{moneySumText(d.off)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
