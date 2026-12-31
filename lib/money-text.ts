import { formatMoney } from "@/lib/offerings";

/** An amount in minor units as text, e.g. "$480"; "—" when it isn't known. */
export function moneyText(minor: number | undefined, currency = "usd"): string {
  return minor === undefined ? "—" : formatMoney(minor / 100, currency);
}

/** Amounts in minor units by currency as one text, e.g. "$480 + €90"; "—" when there are none. */
export function moneySumText(byCurrency: Readonly<Record<string, number>>): string {
  return Object.entries(byCurrency).map(([c, m]) => moneyText(m, c)).join(" + ") || "—";
}
