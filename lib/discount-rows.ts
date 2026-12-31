/**
 * The "Promo codes and discounts" table of the Enrollments page: every discount that can apply to one
 * course, with its uses and status now. Pure (no file access): lib/discount-rows-load.ts reads the data.
 */
import type { LoadedDiscountCode } from "@/lib/discount-codes";
import type { DiscountRule } from "@/lib/discounts";
import { moneyText } from "@/lib/money-text";

export type DiscountStatus = "stopped" | "ended" | "not started yet" | "used up" | "active";

/** `admin`: who made it on this page, and when; none for a rule of discounts.yaml. */
export type DiscountRow = { rule: DiscountRule; uses: number; status: DiscountStatus; admin?: { by: string; createdAt: string } };

/** What a discount takes off, e.g. "5% + $30". */
export function discountValue(d: Pick<DiscountRule, "percent" | "amountMinor">, currency: string): string {
  return [d.percent !== undefined ? `${d.percent}%` : null, d.amountMinor !== undefined ? moneyText(d.amountMinor, currency) : null].filter(Boolean).join(" + ");
}

export function discountStatus(d: Pick<DiscountRule, "startsMs" | "endsMs" | "maxUses">, uses: number, nowMs: number, stopped: boolean): DiscountStatus {
  if (stopped && d.endsMs !== undefined && d.endsMs <= nowMs) return "stopped";
  if (d.endsMs !== undefined && d.endsMs <= nowMs) return "ended";
  if (d.startsMs !== undefined && d.startsMs > nowMs) return "not started yet";
  if (d.maxUses !== undefined && uses >= d.maxUses) return "used up";
  return "active";
}

/** The first and the last day a discount works, e.g. "2027-01-01 – 2027-06-30", "2027-05-01 – …" or "any time". */
export function discountDates(d: Pick<DiscountRule, "startsMs" | "endsMs">): string {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const from = d.startsMs === undefined ? null : day(d.startsMs);
  // endsMs is exclusive: the last day is the one just before it.
  const until = d.endsMs === undefined ? null : day(d.endsMs - 1);
  return from || until ? `${from ?? "…"} – ${until ?? "…"}` : "any time";
}

/** The discounts that can apply to this course, in the order they are loaded. */
export function discountRows(
  discounts: readonly DiscountRule[],
  adminCodes: readonly LoadedDiscountCode[],
  usesById: ReadonlyMap<string, number>,
  offeringSlug: string,
  nowMs: number
): DiscountRow[] {
  const admin = new Map(adminCodes.map((c) => [c.id, c]));
  return discounts
    .filter((d) => d.offerings === "all" || d.offerings.includes(offeringSlug))
    .map((rule) => {
      const a = admin.get(rule.id);
      const uses = usesById.get(rule.id) ?? 0;
      return { rule, uses, status: discountStatus(rule, uses, nowMs, Boolean(a?.stoppedAt)), ...(a ? { admin: { by: a.by, createdAt: a.createdAt } } : {}) };
    });
}
