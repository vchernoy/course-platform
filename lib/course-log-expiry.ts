/**
 * When a person's course log (lib/course-log.ts) is deleted: a year after their access to the course
 * ends, or a year after the last entry while their access has no end date (KEEP_SECONDS).
 *
 * The whole Redis key carries that expiry, so deleting needs no scan. A write only makes sure of "at
 * least a year from now" (lib/course-log.ts); the daily job (app/api/cron/user-state-backup) sets the
 * exact time from the access as it is that day, because access can be extended, closed, refunded or
 * moved to another email.
 *
 * - The first day the job finds no access, it notes since when in the log (`endedAt`), and the year runs
 *   from there. If they get access again, the note goes, and that access counts.
 * - Access without an end date that comes back (a dispute won, a closure undone) never brings the deletion
 *   forward: someone who last used the course long ago would lose their log that same day.
 * - "Since when" is the end on record (the last day, a refund, an owner's closure) if that is recent.
 *   An older one isn't the end of the access there was until now: they had access again since, through
 *   something no longer on record (a second purchase refunded, a row deleted by hand). Then, and with no
 *   end on record at all (a household place that ended, a payment held by a dispute, a course this site
 *   no longer has), it is the day the job finds it.
 * - While a customer's access data can't be read, nothing of theirs is deleted: their logs are kept
 *   at least UNREADABLE_KEEP_SECONDS more, every day anew. The time they were to be deleted before that
 *   is noted (`held`), and the next run that can read the access goes on from it, so failures don't add
 *   up.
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
/** How old an end on record may be when the job first sees it: a slow deploy or a few missed runs. */
const RECENT_SECONDS = 7 * DAY;

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

/** When a log is deleted, and since when there is no access (null: there is). `held`: LogMeta. */
export type LogTimes = { expiresAt: number; endedAt: number | null; held?: number };

/** Both times for this access. `endedAt` as noted before, null when the last run still found access. */
export function logExpiry(access: CourseAccess, { last, expiresAt, endedAt }: Pick<LogMeta, "last" | "expiresAt" | "endedAt">, now: number): LogTimes {
  if (access.state === "no-end") {
    // A time within a year from now is left from when there was no access (a year after that end), so it
    // stands, also on the days after, when the note is gone. A later one is from an end date that was
    // still to come, and goes with it.
    const floor = expiresAt !== null && expiresAt <= now + KEEP_SECONDS ? expiresAt : 0;
    return { expiresAt: Math.max(last + KEEP_SECONDS, floor), endedAt: null };
  }
  const end = access.state === "until" ? seconds(`${access.day}T00:00:00Z`) + DAY : access.state === "ended" ? seconds(access.at) : null;
  if (access.state === "until" && end! > now) return { expiresAt: Math.max(end!, last) + KEEP_SECONDS, endedAt: null };
  // Noted once and then kept, or the year would start anew every day.
  const since = endedAt ?? (end !== null && end >= now - RECENT_SECONDS ? end : now);
  return { expiresAt: Math.max(since, last) + KEEP_SECONDS, endedAt: since };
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

export type TimedLog = Pick<LogMeta, "email" | "offering" | "last" | "expiresAt" | "endedAt" | "held">;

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
    return wanted !== null && wanted.expiresAt <= now;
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
    if (!wanted) continue;
    // A day's difference isn't worth a write: an active student's log would get one every day.
    const same = m.expiresAt !== null && wanted.expiresAt > now && Math.abs(wanted.expiresAt - m.expiresAt) < DAY;
    if (same && wanted.endedAt === m.endedAt && wanted.held === m.held) continue;
    const set = await store.setExpiry(m.key, m.last, wanted.expiresAt, wanted.endedAt, wanted.held);
    if (set === 1) result.changed++;
    else if (set === -1) result.deleted++;
  }
  result.unreadable = access.unreadable();
  return result;
}

/** Null: leave both times as they are. */
function wantedExpiry(m: TimedLog, now: number, customer: string | null, lookupFor: (customer: string) => AccessLookup | null): LogTimes | null {
  // What the log was owed before it was kept longer for access that couldn't be read.
  const owed = { ...m, expiresAt: m.held ?? m.expiresAt };
  // A course this site no longer has: nothing says when access ended.
  if (!customer) return logExpiry({ state: "unknown" }, owed, now);
  const lookup = lookupFor(customer);
  if (lookup) return logExpiry(lookup(m.email, m.offering), owed, now);
  const least = now + UNREADABLE_KEEP_SECONDS;
  if (m.expiresAt !== null && m.expiresAt >= least) return null;
  // Every log has an expiry; should one ever lack it, it gets the shortest it is owed.
  if (m.expiresAt === null) return { expiresAt: Math.max(m.last + KEEP_SECONDS, least), endedAt: m.endedAt };
  return { expiresAt: least, endedAt: m.endedAt, held: m.held ?? m.expiresAt };
}
