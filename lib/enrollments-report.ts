import type { EnrollmentRecord, RefundRecord } from "@/lib/enrollment-records";
import type { StudentsConfig } from "@/lib/students";

export type EnrollmentStatus = "active" | "expired" | "refunded";

export type PaidRow = {
  email: string;
  name?: string;
  paidAt: string;
  /** Minor units as charged, and currency. */
  amount?: number;
  currency?: string;
  listAmount?: number;
  discounts: string[];
  codes: string[];
  until?: string;
  status: EnrollmentStatus;
  refundedAt?: string;
  stripeSession: string;
  /** Active, and the same buyer (email) has other active payments for this course: a repeat payment. */
  paidTimes?: number;
};

export type ManualRow = { email: string; until?: string; status: "active" | "expired" };

export type EnrollmentReport = {
  paid: PaidRow[];
  manual: ManualRow[];
  /** Sum of non-refunded payments by currency, in minor units. */
  revenue: Record<string, number>;
  counts: { active: number; expired: number; refunded: number; manualActive: number };
  /** Buyers with more than one active payment for this course. */
  repeatBuyers: number;
};

function statusOf(until: string | undefined, today: string): "active" | "expired" {
  return until && until < today ? "expired" : "active";
}

/**
 * Who enrolled in one offering and how: paid checkouts (newest first, refunds marked) and hand-added
 * students.yaml rows. Pure: the page loads the records, this only arranges them.
 */
export function enrollmentReport(
  offeringSlug: string,
  records: readonly (EnrollmentRecord & { refund?: RefundRecord })[],
  manual: StudentsConfig,
  today: string
): EnrollmentReport {
  const paid: PaidRow[] = records
    .filter((r) => r.offering === offeringSlug)
    .map((r) => ({
      buyer: r.email.trim().toLowerCase(),
      email: r.email,
      ...(r.name ? { name: r.name } : {}),
      paidAt: r.paidAt,
      ...(r.amount !== undefined ? { amount: r.amount } : {}),
      ...(r.currency ? { currency: r.currency } : {}),
      ...(r.listAmount !== undefined ? { listAmount: r.listAmount } : {}),
      discounts: r.discounts ?? [],
      codes: r.codes ?? [],
      ...(r.until ? { until: r.until } : {}),
      status: r.refund ? ("refunded" as const) : statusOf(r.until, today),
      ...(r.refund ? { refundedAt: r.refund.refundedAt } : {}),
      stripeSession: r.stripeSession,
    }))
    .sort((a, b) => (a.paidAt < b.paidAt ? 1 : a.paidAt > b.paidAt ? -1 : 0))
    .map((r, _i, all) => {
      const { buyer, ...row } = r;
      // Buying again after access ended is a renewal, not a repeat.
      if (row.status !== "active") return row;
      const n = all.filter((o) => o.buyer === buyer && o.status === "active").length;
      return n > 1 ? { ...row, paidTimes: n } : row;
    });

  const manualRows: ManualRow[] = manual.students
    .filter((s) => s.offerings.includes(offeringSlug))
    .map((s) => {
      const until = s.until?.[offeringSlug];
      return { email: s.email, ...(until ? { until } : {}), status: statusOf(until, today) };
    })
    .sort((a, b) => a.email.localeCompare(b.email));

  const revenue: Record<string, number> = {};
  for (const r of paid) {
    if (r.status === "refunded" || r.amount === undefined) continue;
    const c = r.currency ?? "usd";
    revenue[c] = (revenue[c] ?? 0) + r.amount;
  }
  return {
    paid,
    manual: manualRows,
    revenue,
    counts: {
      active: paid.filter((r) => r.status === "active").length,
      expired: paid.filter((r) => r.status === "expired").length,
      refunded: paid.filter((r) => r.status === "refunded").length,
      manualActive: manualRows.filter((r) => r.status === "active").length,
    },
    repeatBuyers: new Set(paid.filter((r) => r.paidTimes).map((r) => r.email.trim().toLowerCase())).size,
  };
}

/** CSV of the paid rows (for a spreadsheet); every field quoted. */
export function paidRowsCsv(rows: readonly PaidRow[]): string {
  const head = ["email", "name", "paid_at", "amount", "currency", "list_amount", "discounts", "codes", "access_until", "status", "refunded_at", "stripe_session"];
  const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const money = (m?: number) => (m === undefined ? "" : (m / 100).toFixed(2));
  // A leading = + - @ would make a spreadsheet run the cell as a formula.
  const safe = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
  return [
    head.join(","),
    ...rows.map((r) =>
      [r.email, r.name ?? "", r.paidAt, money(r.amount), r.currency ?? "", money(r.listAmount), r.discounts.join(" "), r.codes.join(" "), r.until ?? "", r.status, r.refundedAt ?? "", r.stripeSession]
        .map((v) => q(safe(v)))
        .join(",")
    ),
  ].join("\n") + "\n";
}
