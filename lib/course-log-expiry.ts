/**
 * When a person's course log (lib/course-log.ts) is deleted: a year after their access to the course
 * ends, or a year after the last entry while their access has no end date (KEEP_SECONDS).
 *
 * The whole Redis key carries that expiry, so deleting needs no scan. A write only makes sure of "at
 * least a year from now" (lib/course-log.ts); the daily job (app/api/cron/user-state-backup) sets the
 * exact time from the access as it is that day, because access can be extended, closed, refunded or
 * moved to another email. It errs on the side of keeping:
 *
 * - An access date, a refund or an owner's closure on record gives the exact time.
 * - Someone who isn't found at all (a household place that ended, a row deleted by hand, a record that
 *   can't be parsed, a course this site no longer has) has no end on record, and the time set before may
 *   be years away. It is lowered to a year from the day the job first finds them so. Later days leave it
 *   alone, because it is only ever lowered; if their access is found again, that sets the time again.
 * - While a customer's access data can't be read, nothing of theirs is deleted: their logs are kept
 *   at least UNREADABLE_KEEP_SECONDS more, every day anew.
 */
import { customerOfOffering } from "@/lib/content-roots";
import { KEEP_SECONDS, type CourseLogStore, type LogMeta } from "@/lib/course-log";
import { loadAccessChanges, loadAllEnrollmentRecords } from "@/lib/enrollment-records";
import { loadStudentsForCustomer, normalizeEmail, type StudentEntry } from "@/lib/students";

/**
 * "no-end": has access, no end date. "until": access up to and including that day, past or to come.
 * "ended": no access now, and when it ended. "unknown": nothing on record says so.
 */
export type CourseAccess = { state: "no-end" } | { state: "until"; day: string } | { state: "ended"; at: string } | { state: "unknown" };
export type AccessLookup = (email: string, offering: string) => CourseAccess;

export const UNREADABLE_KEEP_SECONDS = 30 * 24 * 3600;
const DAY = 86_400;

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

/** The expiry (Unix s) for this access, or null to leave the one that is set (`expiresAt`). */
export function logExpiry(access: CourseAccess, { last, expiresAt }: Pick<LogMeta, "last" | "expiresAt">, now: number): number | null {
  switch (access.state) {
    case "no-end":
      return last + KEEP_SECONDS;
    case "until":
      return Math.max(seconds(`${access.day}T00:00:00Z`) + DAY, last) + KEEP_SECONDS;
    case "ended":
      return Math.max(seconds(access.at), last) + KEEP_SECONDS;
    case "unknown":
      // Never later than what is set, or the year would start anew every day.
      return expiresAt !== null && expiresAt > now + KEEP_SECONDS ? now + KEEP_SECONDS : null;
  }
}

/** Everyone's access to a customer's courses now, or when it ended. Throws when it can't be read. */
export function loadAccessLookup(customer: string): AccessLookup {
  const rows = new Map<string, StudentEntry>(loadStudentsForCustomer(customer).students.map((s) => [normalizeEmail(s.email), s]));
  const ended = new Map<string, string>();
  const note = (email: string, offering: string, at: string) => {
    const k = `${normalizeEmail(email)}\n${offering}`;
    const prev = ended.get(k);
    if (!prev || Date.parse(at) > Date.parse(prev)) ended.set(k, at);
  };
  for (const r of loadAllEnrollmentRecords(customer)) if (r.refund) note(r.email, r.offering, r.refund.refundedAt);
  for (const c of loadAccessChanges(customer)) if (c.action === "end") note(c.email, c.offering, c.at);
  return (email, offering) => {
    const e = normalizeEmail(email);
    const row = rows.get(e);
    if (row?.offerings.includes(offering)) {
      const until = row.until?.[offering];
      return until ? { state: "until", day: until } : { state: "no-end" };
    }
    const at = ended.get(`${e}\n${offering}`);
    return at ? { state: "ended", at } : { state: "unknown" };
  };
}

type ExpiryDeps = { nowMs?: number; customerOf?: (offering: string) => string | null; lookup?: (customer: string) => AccessLookup };

/** Each customer's access, read once; null when it can't be read. */
function accessByCustomer(deps: ExpiryDeps): { of: (customer: string) => AccessLookup | null; unreadable: () => string[] } {
  const lookups = new Map<string, AccessLookup | null>();
  const of = (customer: string): AccessLookup | null => {
    if (!lookups.has(customer)) {
      let lookup: AccessLookup | null = null;
      try {
        lookup = (deps.lookup ?? loadAccessLookup)(customer);
      } catch (e) {
        console.error(`[course-log] ${customer}: access can't be read, logs are kept: ${e instanceof Error ? e.name : "error"}`);
      }
      lookups.set(customer, lookup);
    }
    return lookups.get(customer)!;
  };
  return { of, unreadable: () => [...lookups].filter(([, l]) => !l).map(([c]) => c) };
}

export type TimedLog = Pick<LogMeta, "email" | "offering" | "last" | "expiresAt">;

/**
 * Tells whether a log from an older daily copy is over by now, so that its absence from Redis is no
 * loss: its own time has passed, or today's access puts it in the past.
 */
export function logOverCheck(deps: ExpiryDeps = {}): (log: TimedLog) => boolean {
  const now = Math.floor((deps.nowMs ?? Date.now()) / 1000);
  const access = accessByCustomer(deps);
  return (log) => {
    if (log.expiresAt !== null && log.expiresAt <= now) return true;
    const wanted = wantedExpiry(log, now, (deps.customerOf ?? customerOfOffering)(log.offering), access.of);
    return wanted !== null && wanted <= now;
  };
}

export type ExpiryResult = { logs: number; changed: number; deleted: number; unreadable: string[] };

/** Sets every log's expiry from today's access. Counts and customer ids only. */
export async function refreshLogExpiry(store: CourseLogStore, deps: ExpiryDeps = {}): Promise<ExpiryResult> {
  const nowMs = deps.nowMs ?? Date.now();
  const now = Math.floor(nowMs / 1000);
  const customerOf = deps.customerOf ?? customerOfOffering;
  const access = accessByCustomer(deps);

  const metas = await store.metas(await store.keys(), nowMs);
  const result: ExpiryResult = { logs: metas.length, changed: 0, deleted: 0, unreadable: [] };
  for (const m of metas) {
    const wanted = wantedExpiry(m, now, customerOf(m.offering), access.of);
    // A day's difference isn't worth a write: an active student's log would get one every day.
    if (wanted === null || (m.expiresAt !== null && wanted > now && Math.abs(wanted - m.expiresAt) < DAY)) continue;
    const set = await store.setExpiry(m.key, m.last, wanted);
    if (set === 1) result.changed++;
    else if (set === -1) result.deleted++;
  }
  result.unreadable = access.unreadable();
  return result;
}

function wantedExpiry(m: TimedLog, now: number, customer: string | null, lookupFor: (customer: string) => AccessLookup | null): number | null {
  // Every log has an expiry; should one ever lack it, it gets the shortest it is owed.
  const unset = m.expiresAt === null ? Math.max(m.last + KEEP_SECONDS, now + UNREADABLE_KEEP_SECONDS) : null;
  // A course this site no longer has: nothing says when access ended.
  if (!customer) return logExpiry({ state: "unknown" }, m, now) ?? unset;
  const lookup = lookupFor(customer);
  if (!lookup) return m.expiresAt !== null && m.expiresAt >= now + UNREADABLE_KEEP_SECONDS ? null : (unset ?? now + UNREADABLE_KEEP_SECONDS);
  return logExpiry(lookup(m.email, m.offering), m, now) ?? unset;
}
