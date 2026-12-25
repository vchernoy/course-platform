import type { RosterRow, RosterStatus, RosterVia } from "@/lib/roster";
import { defuseCsvFormula } from "@/lib/csv-cell";

/**
 * Filters of the admin's Students table (#167), kept in the URL query so a view can be shared:
 * `course` (offering slugs, or "all"), `via`, `status`, `has`, `q`. Within one group any chip
 * matches (OR); groups combine with AND. Browser-safe: no server imports.
 */
/** The table's "course" for people who bought on the previous platform (not a real offering). */
export const PAST_COURSE = "past-xl";
export const PAST_COURSE_TITLE = "Past (XL)";

export const SPECIAL = ["discount", "household", "member", "twice", "notnew"] as const;
export type Special = (typeof SPECIAL)[number];
export const SPECIAL_LABEL: Record<Special, string> = {
  discount: "With a discount or code",
  household: "Has household members",
  member: "Is a household member",
  twice: "Paid twice",
  notnew: "Not in any new course",
};
export const VIA_LABEL: Record<RosterVia, string> = { paid: "Paid", credit: "Credit", manual: "Added by hand", household: "Household", file: "students.yaml", xl: "XL (past)" };
export const STATUS_LABEL: Record<RosterStatus, string> = { active: "Active", expired: "Expired", closed: "Closed", refunded: "Refunded", disputed: "Payment disputed", past: "Past" };

export type RosterFilters = { course: string[] | "all"; via: RosterVia[]; status: RosterStatus[]; has: Special[]; q: string };

const VIAS: readonly string[] = ["paid", "credit", "manual", "household", "file", "xl"];
const STATUSES: readonly string[] = ["active", "expired", "closed", "refunded", "disputed", "past"];

/** Filters from a query string; the defaults are this offering and active students. */
export function parseRosterFilters(search: string, current: string): RosterFilters {
  const p = new URLSearchParams(search);
  const list = (k: string) => (p.get(k) ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const course = p.get("course") === "all" ? "all" : list("course").length ? list("course") : [current];
  return {
    course,
    via: list("via").filter((v): v is RosterVia => VIAS.includes(v)),
    status: p.has("status") ? list("status").filter((s): s is RosterStatus => STATUSES.includes(s)) : ["active"],
    has: list("has").filter((s): s is Special => (SPECIAL as readonly string[]).includes(s)),
    q: (p.get("q") ?? "").slice(0, 100),
  };
}

/** The query string for filters (defaults left out, so the plain page is the default view). */
export function rosterFiltersQuery(f: RosterFilters, current: string): string {
  const p = new URLSearchParams();
  if (f.course === "all") p.set("course", "all");
  else if (!(f.course.length === 1 && f.course[0] === current)) p.set("course", f.course.join(","));
  if (f.via.length) p.set("via", f.via.join(","));
  if (!(f.status.length === 1 && f.status[0] === "active")) p.set("status", f.status.join(","));
  if (f.has.length) p.set("has", f.has.join(","));
  if (f.q.trim()) p.set("q", f.q.trim());
  const s = p.toString();
  return s ? `?${s}` : "";
}

function hasSpecial(r: RosterRow, s: Special, inNew: ReadonlySet<string>): boolean {
  if (s === "notnew") return !inNew.has(r.email);
  if (s === "discount") return r.discounts.length > 0 || r.codes.length > 0;
  if (s === "household") return r.members.length > 0;
  if (s === "member") return !!r.householdOf;
  return r.offering !== PAST_COURSE && (r.paid?.times ?? 0) > 1;
}

export function filterRoster(rows: readonly RosterRow[], f: RosterFilters): RosterRow[] {
  const q = f.q.trim().toLowerCase();
  // Everyone with a row in a course on this platform, whatever its status.
  const inNew = new Set(rows.filter((r) => r.offering !== PAST_COURSE).map((r) => r.email));
  return rows.filter(
    (r) =>
      (f.course === "all" || f.course.includes(r.offering)) &&
      (!f.via.length || r.via.some((v) => f.via.includes(v))) &&
      (!f.status.length || f.status.includes(r.status)) &&
      (!f.has.length || f.has.some((s) => hasSpecial(r, s, inNew))) &&
      (!q || r.email.includes(q) || (r.name ?? "").toLowerCase().includes(q) || (r.householdOf ?? "").includes(q))
  );
}

/** The filtered rows as CSV for a spreadsheet; every field quoted, formula-looking cells defused. */
export function rosterCsv(rows: readonly RosterRow[]): string {
  const head = ["email", "name", "course", "how", "status", "access_until", "paid", "currency", "times_paid", "refunds", "discounts", "codes", "household_of", "relation", "household_members", "added", "added_by", "past_purchases", "unsubscribed"];
  const q = (v: string) => `"${defuseCsvFormula(v).replace(/"/g, '""')}"`;
  const out = [head.join(",")];
  for (const r of rows) {
    out.push(
      [
        r.email,
        r.name ?? "",
        r.offering,
        r.via.join(" "),
        r.status,
        r.until ?? "",
        r.paid?.amount !== undefined ? (r.paid.amount / 100).toFixed(2) : "",
        r.paid?.currency ?? "",
        String(r.paid?.times ?? 0),
        String(r.refunds),
        r.discounts.join(" "),
        r.codes.join(" "),
        r.householdOf ?? "",
        r.relation ?? "",
        r.members.map((m) => m.email).join(" "),
        r.addedAt ?? "",
        r.addedBy ?? "",
        (r.purchases ?? []).map((p) => `${p.date} ${p.product}${p.amount !== undefined ? ` ${p.amount} ${p.currency ?? "usd"}` : ""}`).join("; "),
        r.unsubscribed ? "yes" : "",
      ]
        .map(q)
        .join(",")
    );
  }
  return out.join("\n") + "\n";
}

/**
 * The selected people for a mailing-list import (e.g. Kit): one line per email, first name from the
 * name. Anyone who unsubscribed from the old list (on these rows or in `unsubscribed`) is left out;
 * `skipped` says how many.
 */
export function mailingCsv(rows: readonly RosterRow[], unsubscribed: ReadonlySet<string> = new Set()): { csv: string; count: number; skipped: number } {
  const q = (v: string) => `"${defuseCsvFormula(v).replace(/"/g, '""')}"`;
  // Unsubscribed on any of their rows: the selected ones, or others the caller knows about (their past-XL row).
  const off = new Set(rows.filter((r) => r.unsubscribed || unsubscribed.has(r.email)).map((r) => r.email));
  const seen = new Map<string, string>();
  for (const r of rows) if (!off.has(r.email) && (!seen.has(r.email) || (!seen.get(r.email) && r.name))) seen.set(r.email, r.name?.trim().split(/\s+/)[0] ?? "");
  const lines = ["email,first_name", ...[...seen].map(([e, n]) => [e, n].map(q).join(","))];
  return { csv: `${lines.join("\n")}\n`, count: seen.size, skipped: off.size };
}
