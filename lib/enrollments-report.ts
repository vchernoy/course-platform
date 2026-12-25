import type { LoadedEnrollmentRecord } from "@/lib/enrollment-records";
import type { StudentsConfig } from "@/lib/students";
import { RELATIONS, type Household, type HouseholdMember, type HouseholdRequest, type Relation } from "@/lib/household";
import { defuseCsvFormula } from "@/lib/csv-cell";

/** "disputed": a card dispute of the payment is open, so its access is paused (lib/disputes.ts). */
export type EnrollmentStatus = "active" | "expired" | "refunded" | "disputed";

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
  /** The Stripe dispute that is open (status "disputed") or was lost (status "refunded"), and since when. */
  dispute?: { id: string; since: string };
  stripeSession: string;
  /** Household members (#96) of this payment; they lose access with a refund, or while a dispute is open. */
  household: { members: HouseholdMember[]; pending: HouseholdRequest[]; declined: HouseholdRequest[] };
  /** Active, and the same buyer (email) has other active payments for this course: a repeat payment. */
  paidTimes?: number;
};

/** A household not tied to a payment (lib/household.ts `host`), for the CSV. */
export type HostedHouseholdCsv = { host: string; until?: string; status: "active" | "no access"; members: readonly HouseholdMember[] };

export type ManualRow = { email: string; until?: string; status: "active" | "expired" };

export type EnrollmentReport = {
  paid: PaidRow[];
  manual: ManualRow[];
  /** Sum of non-refunded payments by currency, in minor units (net of refunds; one with an open dispute still counts). */
  revenue: Record<string, number>;
  /** All payments by currency, refunded ones included, and the refunded part. */
  gross: Record<string, number>;
  refunds: Record<string, number>;
  /** Average non-refunded payment by currency, in minor units (rounded). */
  average: Record<string, number>;
  /** Non-refunded payments per discount (or combination of stacked discounts): how many, and the amount given off. */
  byDiscount: { id: string; payments: number; off: Record<string, number> }[];
  counts: {
    active: number;
    expired: number;
    refunded: number;
    /** Payments with an open card dispute. */
    disputed: number;
    manualActive: number;
    /** Household members of payments that aren't refunded. */
    householdMembers: number;
    /** People with access through a payment that still counts: payers (active) plus their members. */
    participants: number;
  };
  /** Household requests (#96) by relation: asked (pending + decided + approved from a request), approved, declined, pending. */
  householdRequests: Record<Relation, { asked: number; approved: number; declined: number; pending: number }>;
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
  records: readonly LoadedEnrollmentRecord[],
  manual: StudentsConfig,
  today: string,
  households: ReadonlyMap<string, Household> = new Map()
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
      status: r.refund ? ("refunded" as const) : r.dispute ? ("disputed" as const) : statusOf(r.until, today),
      ...(r.refund ? { refundedAt: r.refund.refundedAt } : {}),
      ...(r.refund?.dispute ? { dispute: { id: r.refund.dispute, since: r.refund.refundedAt } } : r.dispute ? { dispute: { id: r.dispute.dispute, since: r.dispute.at } } : {}),
      stripeSession: r.stripeSession,
      household: (() => {
        const h = households.get(r.stripeSession);
        return h && h.offering === r.offering ? { members: h.members, pending: h.pending, declined: h.declined } : { members: [], pending: [], declined: [] };
      })(),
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
  const gross: Record<string, number> = {};
  const refunds: Record<string, number> = {};
  const kept: Record<string, number> = {};
  const discountMap = new Map<string, { payments: number; off: Record<string, number> }>();
  for (const r of paid) {
    if (r.amount === undefined) continue;
    const c = r.currency ?? "usd";
    gross[c] = (gross[c] ?? 0) + r.amount;
    if (r.status === "refunded") {
      refunds[c] = (refunds[c] ?? 0) + r.amount;
      continue;
    }
    kept[c] = (kept[c] ?? 0) + 1;
    // Records keep the total saving, not each rule's share, so stacked discounts are reported as
    // their combination ("a + b"), never as each one getting the whole saving. Codes name the same
    // discounts (the code the buyer typed), so they only label payments that have no discount ids.
    const key = r.discounts.length ? [...r.discounts].sort().join(" + ") : r.codes.length ? [...r.codes].sort().join(" + ") : "";
    if (key) {
      const d = discountMap.get(key) ?? { payments: 0, off: {} };
      d.payments++;
      if (r.listAmount !== undefined) d.off[c] = (d.off[c] ?? 0) + Math.max(0, r.listAmount - r.amount);
      discountMap.set(key, d);
    }
  }
  const average = Object.fromEntries(Object.entries(revenue).map(([c, m]) => [c, Math.round(m / (kept[c] || 1))]));
  const counting = paid.filter((r) => r.status !== "refunded");
  const householdMembers = counting.reduce((n, r) => n + r.household.members.length, 0);
  const householdRequests = Object.fromEntries(RELATIONS.map((rel) => [rel, { asked: 0, approved: 0, declined: 0, pending: 0 }])) as EnrollmentReport["householdRequests"];
  for (const r of paid) {
    for (const m of r.household.members) {
      householdRequests[m.relation].approved++;
      if (m.requestedAt) householdRequests[m.relation].asked++;
    }
    for (const p of r.household.pending) {
      householdRequests[p.relation].pending++;
      householdRequests[p.relation].asked++;
    }
    for (const d of r.household.declined) {
      householdRequests[d.relation].declined++;
      householdRequests[d.relation].asked++;
    }
  }
  return {
    paid,
    manual: manualRows,
    revenue,
    gross,
    refunds,
    average,
    byDiscount: [...discountMap].map(([id, d]) => ({ id, ...d })).sort((a, b) => b.payments - a.payments || a.id.localeCompare(b.id)),
    counts: {
      active: paid.filter((r) => r.status === "active").length,
      expired: paid.filter((r) => r.status === "expired").length,
      refunded: paid.filter((r) => r.status === "refunded").length,
      disputed: paid.filter((r) => r.status === "disputed").length,
      manualActive: manualRows.filter((r) => r.status === "active").length,
      householdMembers,
      participants: paid.filter((r) => r.status === "active").reduce((n, r) => n + 1 + r.household.members.length, 0),
    },
    householdRequests,
    repeatBuyers: new Set(paid.filter((r) => r.paidTimes).map((r) => r.email.trim().toLowerCase())).size,
  };
}

/**
 * CSV for a spreadsheet: one row per participant. The payer's row carries the payment (amount,
 * discounts, status); each household member follows it with role "household", the relation and the
 * payer's email, and no amount. Every field quoted.
 */
export function paidRowsCsv(rows: readonly PaidRow[], hosted: readonly HostedHouseholdCsv[] = []): string {
  const head = ["email", "name", "role", "relation", "payer_email", "paid_at", "amount", "currency", "list_amount", "discounts", "codes", "access_until", "status", "refunded_at", "stripe_session"];
  const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const money = (m?: number) => (m === undefined ? "" : (m / 100).toFixed(2));
  // A leading = + - @ would make a spreadsheet run the cell as a formula.
  const safe = defuseCsvFormula;
  const line = (cells: string[]) => cells.map((v) => q(safe(v))).join(",");
  const out = [head.join(",")];
  for (const r of rows) {
    out.push(line([r.email, r.name ?? "", "payer", "", "", r.paidAt, money(r.amount), r.currency ?? "", money(r.listAmount), r.discounts.join(" "), r.codes.join(" "), r.until ?? "", r.status, r.refundedAt ?? "", r.stripeSession]));
    for (const m of r.household.members) {
      out.push(line([m.email, "", "household", m.relation, r.email, m.approvedAt, "", "", "", "", "", r.until ?? "", r.status, r.refundedAt ?? "", r.stripeSession]));
    }
  }
  // Households of students who didn't pay: payer_email is the host; status follows the host's access.
  for (const h of hosted) {
    for (const m of h.members) out.push(line([m.email, "", "household", m.relation, h.host, m.approvedAt, "", "", "", "", "", h.until ?? "", h.status, "", ""]));
  }
  return out.join("\n") + "\n";
}
