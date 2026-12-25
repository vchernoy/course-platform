import type { AccessChange } from "@/lib/access-changes";
import { canAdminSeeEnrollmentsFromConfig, isCustomerOwnerFromConfig, type AdminsConfig } from "@/lib/admins";
import { latestAccessChanges, accessChangeFor } from "@/lib/access-changes";
import type { CreditEnrollment } from "@/lib/credits";
import type { AccountName, LoadedEnrollmentRecord } from "@/lib/enrollment-records";
import type { Household, Relation } from "@/lib/household";
import type { PastPurchase, PastStudent } from "@/lib/past-students";
import { PAST_COURSE } from "@/lib/roster-filter";
import { personNames } from "@/lib/person-names";
import { normalizeEmail, studentAccessUntil, studentAllowsOffering, type StudentEntry, type StudentsConfig } from "@/lib/students";

/**
 * One row per person per offering for the admin's Students table (#167): every way they got in,
 * their access now, payment and discounts, household. Built from the files that already exist; the
 * page filters in the browser (lib/roster-filter.ts). Pure: the page loads the inputs.
 */

/** How someone got access, in the order shown. "file": a students.yaml row; "xl": bought on the previous platform. */
export const ROSTER_VIA = ["paid", "credit", "manual", "household", "file", "xl"] as const;
export type RosterVia = (typeof ROSTER_VIA)[number];
/** "disputed": no access because a card dispute of the payment that covers them is open (lib/disputes.ts). */
export const ROSTER_STATUS = ["active", "expired", "closed", "refunded", "disputed", "past"] as const;
export type RosterStatus = (typeof ROSTER_STATUS)[number];

export type RosterRow = {
  email: string;
  name?: string;
  offering: string;
  via: RosterVia[];
  status: RosterStatus;
  /** Last day with access now (or the one that passed), if any. */
  until?: string;
  /** Non-refunded payments: the latest amount, and how many (more than 1: paid twice). */
  paid?: { amount?: number; currency?: string; listAmount?: number; times: number };
  /** Stripe Checkout sessions of their payments that aren't refunded, latest first (for a refund in Stripe). */
  sessions?: string[];
  /** Refunded payments of this person for this offering. */
  refunds: number;
  discounts: string[];
  codes: string[];
  /** For a household member: the payer's or host's email. */
  householdOf?: string;
  relation?: Relation;
  /** Their own household members. */
  members: { email: string; relation: Relation }[];
  /** Earliest day they got in (YYYY-MM-DD). */
  addedAt?: string;
  /** The owner who gave access by hand (the first such change). */
  addedBy?: string;
  /** Past students (PAST_COURSE): what they bought on the previous platform, oldest first. */
  purchases?: PastPurchase[];
  /** Past students: unsubscribed from the old mailing list. */
  unsubscribed?: true;
};

export { PAST_COURSE, PAST_COURSE_TITLE } from "@/lib/roster-filter";

export type RosterInput = {
  records: readonly LoadedEnrollmentRecord[];
  /** students.yaml rows as written. */
  files: readonly StudentEntry[];
  credits: readonly CreditEnrollment[];
  changes: readonly AccessChange[];
  households: ReadonlyMap<string, Household>;
  /** Everyone's access now (lib/students.ts loadStudentsForCustomer). */
  effective: StudentsConfig;
  today: string;
  /** People who bought on the previous platform (lib/past-students.ts). */
  past?: readonly PastStudent[];
  /** Names from people's accounts (lib/enrollment-records.ts loadAccountNames). */
  accounts?: readonly AccountName[];
};

type Draft = RosterRow & { paidLive: number; paidRefunded: number; householdRefunded: boolean; disputed: boolean };

export function buildRoster(input: RosterInput): RosterRow[] {
  const rows = new Map<string, Draft>();
  const day = (iso: string) => iso.slice(0, 10);
  const get = (email: string, offering: string): Draft => {
    const e = normalizeEmail(email);
    const key = `${offering}\n${e}`;
    let r = rows.get(key);
    if (!r) {
      r = { email: e, offering, via: [], status: "expired", refunds: 0, discounts: [], codes: [], members: [], paidLive: 0, paidRefunded: 0, householdRefunded: false, disputed: false };
      rows.set(key, r);
    }
    return r;
  };
  const add = (r: Draft, via: RosterVia, at?: string) => {
    if (!r.via.includes(via)) r.via.push(via);
    if (at && (!r.addedAt || day(at) < r.addedAt)) r.addedAt = day(at);
  };
  const union = (list: string[], more: readonly string[] | undefined) => {
    for (const x of more ?? []) if (!list.includes(x)) list.push(x);
  };

  // Payments, oldest first so the latest one sets the amount shown.
  const payments = [...input.records].sort((a, b) => a.paidAt.localeCompare(b.paidAt));
  for (const p of payments) {
    const r = get(p.email, p.offering);
    add(r, "paid", p.paidAt);
    if (p.name && !r.name) r.name = p.name;
    if (p.refund) {
      r.paidRefunded++;
      r.refunds++;
    } else {
      r.paidLive++;
      if (p.dispute) r.disputed = true;
      r.sessions = [p.stripeSession, ...(r.sessions ?? [])];
      r.paid = { ...(p.amount !== undefined ? { amount: p.amount } : {}), ...(p.currency ? { currency: p.currency } : {}), ...(p.listAmount !== undefined ? { listAmount: p.listAmount } : {}), times: r.paidLive };
      union(r.discounts, p.discounts);
      union(r.codes, p.codes);
    }
    // Their household: members get the payer's access while the payment counts.
    const h = input.households.get(p.stripeSession);
    if (!h || h.offering !== p.offering) continue;
    for (const m of h.members) {
      const mr = get(m.email, p.offering);
      add(mr, "household", m.approvedAt);
      mr.householdOf = normalizeEmail(p.email);
      mr.relation = m.relation;
      if (p.refund) mr.householdRefunded = true;
      if (p.dispute) mr.disputed = true;
      if (!r.members.some((x) => x.email === m.email)) r.members.push({ email: m.email, relation: m.relation });
    }
  }
  // Households of students who didn't pay (lib/household.ts `host`).
  for (const h of input.households.values()) {
    if (!h.host) continue;
    const host = get(h.host, h.offering);
    for (const m of h.members) {
      const mr = get(m.email, h.offering);
      add(mr, "household", m.approvedAt);
      mr.householdOf = normalizeEmail(h.host);
      mr.relation = m.relation;
      if (!host.members.some((x) => x.email === m.email)) host.members.push({ email: m.email, relation: m.relation });
    }
  }
  for (const c of input.credits) {
    const r = get(c.email, c.offering);
    add(r, "credit", c.enrolledAt);
    union(r.discounts, c.discounts);
  }
  for (const s of input.files) for (const o of s.offerings) add(get(s.email, o), "file");
  const byTime = [...input.changes].sort((a, b) => a.at.localeCompare(b.at));
  for (const c of byTime) {
    const r = get(c.email, c.offering);
    if (c.action !== "grant") continue;
    if (!r.via.includes("manual")) r.addedBy = normalizeEmail(c.by);
    add(r, "manual", c.at);
  }

  const latest = latestAccessChanges(input.changes);
  const out: RosterRow[] = [];
  for (const r of rows.values()) {
    if (!r.via.length) continue; // only an "end" change: nobody to list
    const until = studentAccessUntil(input.effective, r.email, r.offering) ?? undefined;
    let status: RosterStatus;
    if (studentAllowsOffering(input.effective, r.email, r.offering, input.today)) status = "active";
    else if (accessChangeFor(latest, r.email, r.offering)?.action === "end") status = "closed";
    else if (r.disputed) status = "disputed";
    else if ((r.paidRefunded > 0 && r.paidLive === 0 && r.via.every((v) => v === "paid" || v === "household")) || (r.householdRefunded && r.via.length === 1)) status = "refunded";
    else status = "expired";
    const { paidLive: _l, paidRefunded: _r, householdRefunded: _h, disputed: _d, ...row } = r;
    row.via.sort((a, b) => ROSTER_VIA.indexOf(a) - ROSTER_VIA.indexOf(b));
    out.push({ ...row, status, ...(until ? { until } : {}) });
  }
  // One row per past student: reference only, never access.
  for (const p of input.past ?? []) {
    // A total only when every purchase has an amount, all in one currency (no currency means USD, as shown).
    const currencies = new Set(p.purchases.map((x) => x.currency ?? "usd"));
    const currency = [...currencies][0] ?? "usd";
    const total = currencies.size === 1 && p.purchases.every((x) => x.amount !== undefined) ? p.purchases.reduce((n, x) => n + x.amount!, 0) : undefined;
    out.push({
      email: normalizeEmail(p.email),
      ...(p.name ? { name: p.name } : {}),
      offering: PAST_COURSE,
      via: ["xl"],
      status: "past",
      ...(p.purchases.length ? { paid: { ...(total !== undefined ? { amount: Math.round(total * 100), currency } : {}), times: p.purchases.length } } : {}),
      refunds: 0,
      discounts: [],
      codes: [],
      members: [],
      ...(p.purchases[0] ? { addedAt: p.purchases[0].date } : {}),
      purchases: p.purchases,
      ...(p.unsubscribed ? { unsubscribed: true as const } : {}),
    });
  }
  // A name known anywhere for this person (another course's payment, their account, past students) fills every row.
  const names = personNames(input.records, input.past ?? [], input.accounts ?? []);
  for (const r of out) {
    const name = names.get(r.email);
    if (!r.name && name) r.name = name;
  }
  return out.sort((a, b) => a.offering.localeCompare(b.offering) || a.email.localeCompare(b.email));
}

/**
 * The rows one admin may see: everything for an owner of the whole customer (platform scope),
 * otherwise only offerings they own. Student data of other courses never reaches the browser.
 */
export function rosterVisibleTo(rows: readonly RosterRow[], config: AdminsConfig, email: string | undefined): RosterRow[] {
  if (isCustomerOwnerFromConfig(config, email)) return [...rows];
  const allowed = new Map<string, boolean>();
  return rows.filter((r) => {
    // Past students span the whole customer: never through an offering-level grant (e.g. offerings: ["*"]).
    if (r.offering === PAST_COURSE) return false;
    if (!allowed.has(r.offering)) allowed.set(r.offering, canAdminSeeEnrollmentsFromConfig(config, email, r.offering));
    return allowed.get(r.offering)!;
  });
}
