import { accessMoves, latestAccessChanges, paymentHolder, type AccessChange, type AccessMove } from "@/lib/access-changes";
import { customerConfigFiles, readContentFile } from "@/lib/content-roots";
import { isIsoCalendarDate } from "@/lib/dates";
import { loadAccessChanges, loadEnrollmentRecords, loadHouseholds, type EnrollmentRecord } from "@/lib/enrollment-records";
import type { Household } from "@/lib/household";
import { parseYaml } from "@/lib/parse-yaml";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail, todayUtc, validateStudentsContent, type StudentEntry } from "@/lib/students";

/**
 * User groups (#47): named sets of people, in the customer's PRIVATE users source, for pages that
 * aren't tied to one course (`access: group:<id>` on a site page; lib/site-access.ts).
 *
 *   # config/groups.yaml
 *   investing-alumni:
 *     title: Investing course alumni
 *     paidFor: [investing-basics-2026-05, investing-basics-next]
 *   friends:
 *     title: Friends and guests
 *     emails: [someone@example.com, { email: guest@example.com, until: 2027-12-31 }]
 *     until: 2027-12-31          # optional: the whole group
 *
 * Membership, for life unless `until` says otherwise:
 * - `paidFor`: anyone with a paid, non-refunded enrollment in one of these offerings, whatever its
 *   access end date (a refund removes them); hand-added students.yaml rows only with `alumni: true`,
 *   so a free guest seat doesn't become lifetime access by accident;
 * - `emails`: listed people (here, never in a content repository).
 */
export type GroupEmail = { email: string; until?: string };
export type UserGroup = { id: string; title: string; paidFor: string[]; emails: GroupEmail[]; until?: string };
export type GroupsConfig = Record<string, UserGroup>;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function date(raw: unknown, where: string): string | undefined {
  if (raw === undefined) return undefined;
  const v = raw instanceof Date && !Number.isNaN(raw.getTime()) ? raw.toISOString().slice(0, 10) : typeof raw === "string" ? raw.trim() : "";
  if (!isIsoCalendarDate(v)) throw new Error(`groups.yaml: ${where} must be a date like 2027-12-31`);
  return v;
}

export function validateGroupsContent(raw: unknown): GroupsConfig {
  if (raw === null || raw === undefined) return Object.create(null);
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("groups.yaml: must be a mapping of group id to group");
  const out: GroupsConfig = Object.create(null);
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isSafeSlug(id)) throw new Error(`groups.yaml: invalid group id ${JSON.stringify(id)} (lowercase letters, digits, -)`);
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`groups.yaml: ${id} must be a mapping`);
    const g = value as Record<string, unknown>;
    for (const k of Object.keys(g)) if (!["title", "paidFor", "emails", "until"].includes(k)) throw new Error(`groups.yaml: ${id}.${k} is not a group field (title, paidFor, emails, until)`);
    const paidFor = g.paidFor === undefined ? [] : g.paidFor;
    if (!Array.isArray(paidFor) || !paidFor.every((x) => typeof x === "string" && isSafeSlug(x))) throw new Error(`groups.yaml: ${id}.paidFor must be a list of offering slugs`);
    const emailsRaw = g.emails === undefined ? [] : g.emails;
    if (!Array.isArray(emailsRaw)) throw new Error(`groups.yaml: ${id}.emails must be a list`);
    const emails: GroupEmail[] = emailsRaw.map((e, i) => {
      const where = `${id}.emails[${i}]`;
      const obj = typeof e === "string" ? { email: e } : e && typeof e === "object" && !Array.isArray(e) ? (e as Record<string, unknown>) : null;
      if (!obj || typeof obj.email !== "string" || !EMAIL_RE.test(obj.email.trim())) throw new Error(`groups.yaml: ${where} must be an email or { email, until }`);
      const until = date(obj.until, `${where}.until`);
      return { email: normalizeEmail(obj.email), ...(until ? { until } : {}) };
    });
    if (g.title !== undefined && (typeof g.title !== "string" || !g.title.trim())) throw new Error(`groups.yaml: ${id}.title must be text`);
    const until = date(g.until, `${id}.until`);
    out[id] = { id, title: typeof g.title === "string" ? g.title.trim() : id, paidFor: paidFor as string[], emails, ...(until ? { until } : {}) };
  }
  return out;
}

/** Every `config/groups.yaml` of the customer, merged; the same id in two files is an error. */
export function loadGroupsForCustomer(customer: string): GroupsConfig {
  const out: GroupsConfig = Object.create(null);
  for (const file of customerConfigFiles(customer, "groups.yaml")) {
    const groups = validateGroupsContent(parseYaml(readContentFile(file)));
    for (const [id, g] of Object.entries(groups)) {
      if (Object.hasOwn(out, id)) throw new Error(`groups.yaml: group ${id} is defined in more than one source`);
      out[id] = g;
    }
  }
  return out;
}

export type GroupMember = { email: string; via: "email" | "paid" | "household" | "alumni"; offering?: string; stripeSession?: string; until?: string };

/**
 * Every member of a group and why (for the admin page). `records`: paid, non-refunded enrollment
 * records; `manual`: hand-written students.yaml rows (only `alumni: true` rows count); `households`:
 * members a payment covers (#96), who count for `paidFor` like the payer, and lose it with a refund.
 * `latest` and `moves` (lib/access-changes.ts paymentHolder): a payment counts for whoever holds it
 * now. After "Move to another email" that is the new email, not the old one; after Close access on
 * the holder nobody is a `paid` member through it, nor are the household members it covers.
 */
export function groupMembers(
  group: UserGroup,
  records: readonly EnrollmentRecord[],
  manual: readonly StudentEntry[],
  today: string = todayUtc(),
  households: ReadonlyMap<string, Household> = new Map(),
  latest: ReadonlyMap<string, AccessChange> = new Map(),
  moves: ReadonlyMap<string, readonly AccessMove[]> = new Map()
): GroupMember[] {
  if (group.until && group.until < today) return [];
  const paidFor = new Set(group.paidFor);
  const out: GroupMember[] = [];
  for (const e of group.emails) if (!e.until || e.until >= today) out.push({ email: e.email, via: "email", ...(e.until ? { until: e.until } : {}) });
  for (const r of records) {
    const holder = paidFor.has(r.offering) ? paymentHolder(r, latest, moves) : undefined;
    if (holder) out.push({ email: normalizeEmail(holder), via: "paid", offering: r.offering, stripeSession: r.stripeSession });
  }
  for (const r of records) {
    const h = households.get(r.stripeSession);
    if (!paidFor.has(r.offering) || !h || h.offering !== r.offering || !paymentHolder(r, latest, moves)) continue;
    for (const m of h.members) out.push({ email: normalizeEmail(m.email), via: "household", offering: r.offering, stripeSession: r.stripeSession });
  }
  for (const s of manual) {
    if (!s.alumni) continue;
    for (const o of s.offerings) if (paidFor.has(o)) out.push({ email: normalizeEmail(s.email), via: "alumni", offering: o });
  }
  return out;
}

/** The groups this email is in (pure: tests and loaders). */
export function groupsOf(
  email: string,
  groups: GroupsConfig,
  records: readonly EnrollmentRecord[],
  manual: readonly StudentEntry[],
  today: string = todayUtc(),
  households: ReadonlyMap<string, Household> = new Map(),
  latest: ReadonlyMap<string, AccessChange> = new Map(),
  moves: ReadonlyMap<string, readonly AccessMove[]> = new Map()
): Set<string> {
  const e = normalizeEmail(email);
  const out = new Set<string>();
  for (const g of Object.values(groups)) if (groupMembers(g, records, manual, today, households, latest, moves).some((m) => m.email === e)) out.add(g.id);
  return out;
}

/** Hand-written students.yaml rows of a customer, unmerged (the `alumni` flag is per row). */
export function manualStudentRows(customer: string): StudentEntry[] {
  return customerConfigFiles(customer, "students.yaml").flatMap((f) => validateStudentsContent(parseYaml(readContentFile(f))).students);
}

/** The groups of the customer this signed-in email belongs to. */
export function emailGroups(customer: string, email: string): Set<string> {
  const groups = loadGroupsForCustomer(customer);
  if (!Object.keys(groups).length) return new Set();
  const changes = loadAccessChanges(customer);
  return groupsOf(email, groups, loadEnrollmentRecords(customer), manualStudentRows(customer), todayUtc(), loadHouseholds(customer), latestAccessChanges(changes), accessMoves(changes));
}
