import fs from "fs";
import { cache } from "react";
import { customerConfigFiles, customerOfOffering, readContentFile } from "@/lib/content-roots";
import { householdAccessRows, loadAccessChanges, loadCreditEnrollments, loadEnrollmentRecords, loadHouseholds, type EnrollmentRecord } from "@/lib/enrollment-records";
import { accessMoves, type AccessChange, grantRows, latestAccessChanges, payerAccessEnded, withoutOverridden } from "@/lib/access-changes";
import type { CreditEnrollment } from "@/lib/credits";
import type { DisputeMark } from "@/lib/disputes";
import type { Household } from "@/lib/household";
import { parseYaml } from "@/lib/parse-yaml";
import { isIsoCalendarDate } from "./dates";
import { isSafeSlug } from "@/lib/slug";
import { fileErrorText } from "@/lib/yaml-error-text";

/**
 * One student row. `until` holds optional per-offering access end dates (YYYY-MM-DD, inclusive,
 * UTC); an offering without an entry there has no end date.
 */
export type StudentEntry = {
  email: string;
  offerings: string[];
  until?: Record<string, string>;
  /**
   * Per offering, every grant that may open its limited recordings (#37): `joined` (the day the
   * student joined; paid records use the payment day) and `recordingsUntil` (a manual date). Kept
   * apart so the most generous grant wins once the offering's rule is applied (lib/recordings.ts).
   * Present only when some row sets one of them.
   */
  recordings?: Record<string, RecordingGrant[]>;
  /** `alumni: true`: this hand-added row counts toward user groups' `paidFor` (#47; lib/user-groups.ts). */
  alumni?: boolean;
};
export type RecordingGrant = { joined?: string; recordingsUntil?: string };
export type StudentsConfig = { students: StudentEntry[] };

function prefix(msg: string) {
  return `students.yaml: ${msg}`;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** YAML turns unquoted 2027-06-30 into a Date; accept both. */
function asIsoDate(raw: unknown): string | null {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw.toISOString().slice(0, 10);
  if (typeof raw === "string" && isIsoCalendarDate(raw.trim())) return raw.trim();
  return null;
}

/**
 * Each item is a slug, or `{ offering: <slug>, until: YYYY-MM-DD }` for access that ends
 * (e.g. recordings available until 3 months after the course; extend by changing the date).
 */
function normalizeOfferingSlugs(
  raw: unknown,
  studentIndex: string,
  arrayLabel: string
): { slugs: string[]; until: Record<string, string>; recordings: Record<string, RecordingGrant[]> } {
  if (!Array.isArray(raw)) {
    throw new Error(prefix(`${studentIndex}.${arrayLabel} must be an array`));
  }
  if (raw.length === 0) {
    throw new Error(prefix(`${studentIndex}.${arrayLabel} must contain at least one slug`));
  }
  const slugs: string[] = [];
  const until: Record<string, string> = {};
  // Keyed by slug: no prototype, so a slug like "constructor" is just a key.
  const grants: Record<string, RecordingGrant[]> = Object.create(null);
  for (let ci = 0; ci < raw.length; ci++) {
    const c = raw[ci];
    const where = `${studentIndex}.${arrayLabel}[${ci}]`;
    let slug: string;
    let date: string | null = null;
    const grant: RecordingGrant = {};
    if (typeof c === "string" && c.trim()) {
      slug = c.trim();
    } else if (c !== null && typeof c === "object" && !Array.isArray(c)) {
      const o = c as Record<string, unknown>;
      const name = o.offering ?? o.slug;
      if (typeof name !== "string" || !name.trim()) {
        throw new Error(prefix(`${where}.offering must be a non-empty string`));
      }
      slug = name.trim();
      if (o.until !== undefined) {
        date = asIsoDate(o.until);
        if (!date) throw new Error(prefix(`${where}.until must be YYYY-MM-DD`));
      }
      for (const key of ["joined", "recordingsUntil"] as const) {
        if (o[key] === undefined) continue;
        const d = asIsoDate(o[key]);
        if (!d) throw new Error(prefix(`${where}.${key} must be YYYY-MM-DD`));
        grant[key] = d;
      }
    } else {
      throw new Error(prefix(`${where} must be an offering slug or { offering, until, joined, recordingsUntil }`));
    }
    if (!isSafeSlug(slug)) {
      throw new Error(prefix(`${where} invalid offering slug: ${JSON.stringify(slug)}`));
    }
    // The same offering listed twice keeps the most generous grant: no end date beats any date,
    // otherwise the latest date.
    (grants[slug] ??= []).push(grant);
    if (!slugs.includes(slug)) {
      slugs.push(slug);
      if (date) until[slug] = date;
    } else if (slug in until) {
      if (date === null) delete until[slug];
      else if (date > until[slug]!) until[slug] = date;
    }
  }
  return { slugs, until, recordings: withRecordingInfo(grants) };
}

/** Grants per offering, only for offerings where some grant sets a date (else nothing to keep). */
function withRecordingInfo(grants: Record<string, RecordingGrant[]>): Record<string, RecordingGrant[]> {
  return Object.fromEntries(Object.entries(grants).filter(([, list]) => list.some((g) => g.joined || g.recordingsUntil)));
}

/** Validates parsed YAML; throws with a clear message if shape is invalid. */
export function validateStudentsContent(raw: unknown): StudentsConfig {
  if (raw === null || typeof raw !== "object") {
    throw new Error(prefix("root must be a mapping (object)"));
  }
  const o = raw as Record<string, unknown>;

  if (!("students" in o)) {
    throw new Error(prefix('"students" is required'));
  }
  if (!Array.isArray(o.students)) {
    throw new Error(prefix('"students" must be an array'));
  }
  if (o.students.length === 0) {
    throw new Error(prefix('"students" must contain at least one entry'));
  }

  const students: StudentEntry[] = [];
  for (let i = 0; i < o.students.length; i++) {
    const row = o.students[i];
    if (row === null || typeof row !== "object") {
      throw new Error(prefix(`students[${i}] must be an object`));
    }
    const s = row as Record<string, unknown>;
    if (typeof s.email !== "string" || !s.email.trim()) {
      throw new Error(prefix(`students[${i}].email must be a non-empty string`));
    }

    let parsed: { slugs: string[]; until: Record<string, string>; recordings: Record<string, RecordingGrant[]> };
    if ("offerings" in s && s.offerings !== undefined) {
      parsed = normalizeOfferingSlugs(s.offerings, `students[${i}]`, "offerings");
    } else if ("courses" in s && s.courses !== undefined) {
      parsed = normalizeOfferingSlugs(s.courses, `students[${i}]`, "courses");
    } else {
      throw new Error(
        prefix(`students[${i}] must include "offerings" (or legacy "courses")`)
      );
    }

    const entry: StudentEntry = { email: s.email.trim(), offerings: parsed.slugs };
    if (Object.keys(parsed.until).length) entry.until = parsed.until;
    if (Object.keys(parsed.recordings).length) entry.recordings = parsed.recordings;
    if (s.alumni !== undefined) {
      if (typeof s.alumni !== "boolean") throw new Error(prefix(`students[${i}].alumni must be true or false`));
      if (s.alumni) entry.alumni = true;
    }
    students.push(entry);
  }

  return { students };
}


/** Today's date in UTC, YYYY-MM-DD (access end dates are inclusive UTC days). */
export function todayUtc(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Pure allowlist check (used by tests and `emailHasOfferingAccess`): enrolled, and the access end
 * date (if any) is today or later.
 */
export function studentAllowsOffering(
  config: StudentsConfig,
  email: string,
  offeringSlug: string,
  today: string = todayUtc()
): boolean {
  const e = normalizeEmail(email);
  const slug = offeringSlug.trim();
  for (const s of config.students) {
    if (normalizeEmail(s.email) !== e) continue;
    if (!s.offerings.includes(slug)) return false;
    const until = s.until?.[slug];
    return until === undefined || until >= today;
  }
  return false;
}

/** The access end date for this enrollment, or null when it has none (or no enrollment). */
export function studentAccessUntil(config: StudentsConfig, email: string, offeringSlug: string): string | null {
  const e = normalizeEmail(email);
  const row = config.students.find((s) => normalizeEmail(s.email) === e);
  return row?.offerings.includes(offeringSlug) ? row.until?.[offeringSlug] ?? null : null;
}

/** @deprecated use studentAllowsOffering */
export const studentAllowsCourse = studentAllowsOffering;

/**
 * Merge several students files: one row per email, offerings unioned (first-seen order). When the
 * same offering appears more than once, the most generous access wins: no end date beats any date,
 * otherwise the latest date (so an extension in any file takes effect).
 */
export function mergeStudentsConfigs(configs: readonly StudentsConfig[]): StudentsConfig {
  const byEmail = new Map<string, { email: string; offerings: string[]; until: Map<string, string | null>; grants: Map<string, RecordingGrant[]> }>();
  for (const config of configs) {
    for (const row of config.students) {
      const key = normalizeEmail(row.email);
      let acc = byEmail.get(key);
      if (!acc) {
        acc = { email: row.email, offerings: [], until: new Map(), grants: new Map() };
        byEmail.set(key, acc);
      }
      for (const slug of row.offerings) {
        if (!acc.offerings.includes(slug)) acc.offerings.push(slug);
        // A row without dates is a grant too: its recordings count from the course's end.
        const list = acc.grants.get(slug) ?? [];
        list.push(...ownGrants(row.recordings, slug));
        acc.grants.set(slug, list);
        const date = row.until?.[slug] ?? null;
        const prev = acc.until.get(slug);
        if (prev === undefined) acc.until.set(slug, date);
        else if (prev !== null) acc.until.set(slug, date === null ? null : date > prev ? date : prev);
      }
    }
  }
  return {
    students: [...byEmail.values()].map(({ email, offerings, until, grants }) => {
      const dated = Object.fromEntries([...until].filter((e): e is [string, string] => e[1] !== null));
      const recordings = withRecordingInfo(Object.fromEntries(grants));
      return {
        email,
        offerings,
        ...(Object.keys(dated).length ? { until: dated } : {}),
        ...(Object.keys(recordings).length ? { recordings } : {}),
      };
    }),
  };
}

/** The students.yaml rows of one customer's sources, as written (no access changes applied). */
export function loadStudentFileRows(customer: string): StudentEntry[] {
  return customerConfigFiles(customer, "students.yaml").flatMap((f) => readStudentsFile(f).students);
}

function readStudentsFile(file: string): StudentsConfig {
  try {
    return validateStudentsContent(parseYaml(readContentFile(file)));
  } catch (e) {
    throw new Error(`${file}: ${fileErrorText(e)}`);
  }
}

/** Paid enrollment records as a students config (one row per record; merged like any other file). */
export function studentsFromEnrollmentRecords(records: readonly EnrollmentRecord[]): StudentsConfig {
  return {
    students: records.map((r) => ({
      email: r.email,
      offerings: [r.offering],
      ...(r.until ? { until: { [r.offering]: r.until } } : {}),
      recordings: { [r.offering]: [{ joined: r.paidAt.slice(0, 10) }] },
    })),
  };
}

/** Enrollments paid with a credit (lib/credits.ts), as a students config. */
export function studentsFromCreditEnrollments(rows: readonly CreditEnrollment[]): StudentsConfig {
  return {
    students: rows.map((r) => ({
      email: r.email,
      offerings: [r.offering],
      ...(r.until ? { until: { [r.offering]: r.until } } : {}),
      recordings: { [r.offering]: [{ joined: r.enrolledAt.slice(0, 10) }] },
    })),
  };
}

/**
 * Hand-written `config/students.yaml` files of a customer, plus enrollments paid with a credit (the
 * owner's grants), merged; no paid checkouts.
 */
export function loadManualStudentsForCustomer(customer: string): StudentsConfig {
  return manualStudentsForCustomer(customer);
}

/*
 * The loaders below read every students file and enrollment, household, credit and access-change
 * record of a customer. Access checks call them several times while one page renders, so each
 * request reads them once: React's `cache` keeps a result for the rest of the server render (a
 * Server Component or server action). Outside a render (route handlers, scripts, tests) it doesn't
 * keep anything, so every call reads the files again. Treat the returned config as read-only.
 */
const manualStudentsForCustomer = cache((customer: string): StudentsConfig => {
  const latest = latestAccessChanges(loadAccessChanges(customer));
  const credits = loadCreditEnrollments(customer);
  return mergeStudentsConfigs([
    ...customerConfigFiles(customer, "students.yaml").map((f) => ({ students: withoutOverridden(readStudentsFile(f).students, latest) })),
    { students: withoutOverridden(studentsFromCreditEnrollments(credits).students, latest, (_r, i) => credits[i]!.enrolledAt) },
    // Owners' grants in the admin (lib/access-changes.ts) count as added by hand.
    { students: grantRows(latest) },
  ]);
});

/**
 * All `config/students.yaml` files of one customer's sources, plus the paid enrollment records the
 * Stripe webhook wrote (`config/enrollments/**`), merged: the most generous access wins.
 * `household: false` leaves out household members (#96), e.g. for the mailing-list import: the payer
 * gave their address, they didn't agree to emails.
 */
export function loadStudentsForCustomer(customer: string, opts: { household?: boolean } = {}): StudentsConfig {
  return studentsForCustomer(customer, opts.household !== false);
}

const studentsForCustomer = cache((customer: string, withHousehold: boolean): StudentsConfig => buildStudents(customer, withHousehold, []));

/**
 * Everyone's access as it will be once `pending` access changes (just written, not deployed yet)
 * are in: for an owner's close or grant, to see whose household place it ends or gives back.
 */
export function studentsAfterAccessChanges(customer: string, pending: readonly AccessChange[]): StudentsConfig {
  return buildStudents(customer, true, pending);
}

/**
 * Everyone's own access (no household places) without these payments, and with these disputes known:
 * refunds and disputes the webhook just saw, not deployed yet (lib/zoom-join.ts).
 */
export function studentsWithoutPayments(customer: string, sessions: ReadonlySet<string>, disputes: readonly DisputeMark[] = []): StudentsConfig {
  return buildStudents(customer, false, [], sessions, disputes);
}

function buildStudents(customer: string, withHousehold: boolean, pending: readonly AccessChange[], without: ReadonlySet<string> = new Set(), disputes: readonly DisputeMark[] = []): StudentsConfig {
  const records = loadEnrollmentRecords(customer, disputes).filter((r) => !without.has(r.stripeSession));
  // Owners' access changes (lib/access-changes.ts) override every way in that started before them.
  const changes = [...loadAccessChanges(customer), ...pending];
  const latest = latestAccessChanges(changes);
  const credits = loadCreditEnrollments(customer);
  // Everyone's own access: no household places. Hosts of a household not tied to a payment are
  // looked up here, so a household member can't host one (no chains).
  const own: StudentsConfig[] = [
    ...customerConfigFiles(customer, "students.yaml").map((f) => ({ students: withoutOverridden(readStudentsFile(f).students, latest) })),
    { students: withoutOverridden(studentsFromEnrollmentRecords(records).students, latest, (_r, i) => records[i]!.paidAt) },
    { students: withoutOverridden(studentsFromCreditEnrollments(credits).students, latest, (_r, i) => credits[i]!.enrolledAt) },
    { students: grantRows(latest) },
  ];
  if (!withHousehold) return mergeStudentsConfigs(own);
  const households = loadHouseholds(customer);
  // A payment whose holder's access an owner closed no longer covers a household. A move keeps it,
  // and the household then follows the new email: closing that one ends it too.
  const moves = accessMoves(changes);
  const household = householdAccessRows(
    records.filter((r) => !payerAccessEnded(r, latest, moves)),
    households
  );
  const hosted = hostedHouseholdRows(mergeStudentsConfigs(own), households, todayUtc());
  return mergeStudentsConfigs([
    ...own,
    // Household members (#96): the payer's access, same offering, `until` and recordings window.
    {
      students: withoutOverridden(
        household.map((m) => ({
          email: m.email,
          offerings: [m.offering],
          ...(m.until ? { until: { [m.offering]: m.until } } : {}),
          recordings: { [m.offering]: [{ joined: m.joined }] },
        })),
        latest,
        (_r, i) => household[i]!.approvedAt
      ),
    },
    // Households of students who didn't pay through the site: the host's access as it is now.
    { students: withoutOverridden(hosted.map((h) => h.row), latest, (_r, i) => hosted[i]!.approvedAt) },
  ]);
}

/** Whether `email` has a place in a household not tied to a payment, for this offering, today. */
export function hasHostedHouseholdAccess(own: StudentsConfig, households: ReadonlyMap<string, Household>, email: string, offering: string, today: string): boolean {
  const e = normalizeEmail(email);
  return hostedHouseholdRows(own, households, today).some((h) => normalizeEmail(h.row.email) === e && h.row.offerings.includes(offering));
}

/**
 * Members of households not tied to a payment (lib/household.ts `host`): each gets the host's own
 * access to that offering (same end date and recordings) while the host has it (`own` holds no
 * household places, so a member can't pass access on). Pure.
 */
export function hostedHouseholdRows(
  own: StudentsConfig,
  households: ReadonlyMap<string, Household>,
  today: string
): { row: StudentEntry; host: string; approvedAt: string }[] {
  const out: { row: StudentEntry; host: string; approvedAt: string }[] = [];
  for (const h of households.values()) {
    if (!h.host || !studentAllowsOffering(own, h.host, h.offering, today)) continue;
    const until = studentAccessUntil(own, h.host, h.offering);
    const recordings = studentRecordingGrants(own, h.host, h.offering);
    for (const m of h.members) {
      if (normalizeEmail(m.email) === normalizeEmail(h.host)) continue;
      out.push({
        row: { email: m.email, offerings: [h.offering], ...(until ? { until: { [h.offering]: until } } : {}), ...(recordings.length ? { recordings: { [h.offering]: recordings } } : {}) },
        host: h.host,
        approvedAt: m.approvedAt,
      });
    }
  }
  return out;
}

export function canAccessOfferingWithConfig(
  email: string | undefined,
  offeringSlug: string,
  config: StudentsConfig
): boolean {
  if (!email || !isSafeSlug(offeringSlug)) return false;
  return studentAllowsOffering(config, email, offeringSlug);
}

/** @deprecated use canAccessOfferingWithConfig */
export const canAccessCourseWithConfig = canAccessOfferingWithConfig;

/**
 * Whether `email` is enrolled in `offeringSlug`. Only students files from the same customer as the
 * offering count, so one customer's lists can never grant access to another customer's courses.
 */
export function emailHasOfferingAccess(email: string, offeringSlug: string): boolean {
  if (!isSafeSlug(offeringSlug)) return false;
  const customer = customerOfOffering(offeringSlug);
  if (!customer) return false;
  return studentAllowsOffering(loadStudentsForCustomer(customer), email, offeringSlug);
}

/** @deprecated use emailHasOfferingAccess */
export const emailHasCourseAccess = emailHasOfferingAccess;

/** The grants that open this student's limited recordings of an offering ([] when not enrolled). */
export function studentRecordingGrants(config: StudentsConfig, email: string, offeringSlug: string): RecordingGrant[] {
  const e = normalizeEmail(email);
  const row = config.students.find((s) => normalizeEmail(s.email) === e);
  if (!row?.offerings.includes(offeringSlug)) return [];
  return ownGrants(row.recordings, offeringSlug);
}

/**
 * Why a move of `from`'s access to `to` (lib/access-actions.ts) can't be made, or null. A move writes
 * a grant for `to` that overrides `to`'s other ways in (lib/access-changes.ts), so it is refused when
 * `to` already has access to this offering: merging two accesses could shorten one (or widen
 * recordings past both). The owner gives `to` the access they want with "Give access" instead. An
 * expired access of `to` doesn't count: its recordings end with it (lib/recordings.ts). Pure.
 */
export function accessMoveRefusal(config: StudentsConfig, from: string, to: string, offeringSlug: string, today: string = todayUtc()): "same" | "no-access" | "to-has-access" | null {
  if (normalizeEmail(from) === normalizeEmail(to)) return "same";
  if (!studentAllowsOffering(config, from, offeringSlug, "0000-00-00")) return "no-access";
  if (studentAllowsOffering(config, to, offeringSlug, today)) return "to-has-access";
  return null;
}

/** The grants stored for a slug (own keys only), or one plain grant when none are. */
function ownGrants(recordings: Record<string, RecordingGrant[]> | undefined, slug: string): RecordingGrant[] {
  return recordings && Object.hasOwn(recordings, slug) ? recordings[slug]! : [{}];
}

/** Access end date for the signed-in student's enrollment, or null (none / not enrolled). */
export function emailAccessUntil(email: string, offeringSlug: string): string | null {
  if (!isSafeSlug(offeringSlug)) return null;
  const customer = customerOfOffering(offeringSlug);
  if (!customer) return null;
  return studentAccessUntil(loadStudentsForCustomer(customer), email, offeringSlug);
}

/**
 * Household members of `offering` whose access an owner's change ends or gives back (closing or
 * moving the payer or host, or giving it back), for their personal Zoom links (#68). `before` and
 * `after` are everyone's access without and with the change; emails the change names itself are
 * left out (the caller handles those). Pure.
 */
export function householdAccessFlips(
  before: StudentsConfig,
  after: StudentsConfig,
  households: ReadonlyMap<string, Household>,
  offering: string,
  changed: readonly string[]
): { ended: string[]; reopened: string[] } {
  const skip = new Set(changed.map(normalizeEmail));
  const members = new Set<string>();
  for (const h of households.values()) {
    if (h.offering !== offering) continue;
    for (const m of h.members) if (!skip.has(normalizeEmail(m.email))) members.add(normalizeEmail(m.email));
  }
  const ended: string[] = [];
  const reopened: string[] = [];
  for (const email of [...members].sort()) {
    const had = studentAllowsOffering(before, email, offering);
    const has = studentAllowsOffering(after, email, offering);
    if (had && !has) ended.push(email);
    else if (!had && has) reopened.push(email);
  }
  return { ended, reopened };
}
