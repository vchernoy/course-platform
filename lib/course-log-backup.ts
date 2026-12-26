/**
 * The daily copy of the course logs (lib/course-log.ts): one dated file per customer with the logs of
 * that customer's courses, next to the copy of student state (lib/log-branch.ts). An entry deleted
 * from Redis is gone from the copies within about 7 days (at most 30, when the last good copy is held).
 * Restore: docs/user-state.md.
 */
import { isPersonId, parseLogEntry, parseLogKey, type CourseLogStore, type LogMeta } from "@/lib/course-log";
import type { TimedLog } from "@/lib/course-log-expiry";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";

export const LOG_COPY_VERSION = 1;

/**
 * `last`, `expiresAt` and `endedAt` (left out while there is access; LogMeta): Unix seconds. `dropped`:
 * how many of the oldest entries went over the limit, left out when none did.
 * `entries`: the hash fields as stored (lib/course-log.ts parseLogEntry).
 */
export type CopiedLog = { email: string; course: string; last: number; expiresAt: number; endedAt?: number; dropped?: number; entries: Record<string, string> };
export type CourseLogCopy = { version: number; kind: "course-log"; customer: string; logs: CopiedLog[] };

/** Every log in Redis, read once for all customers. */
export async function readAllLogs(store: CourseLogStore, nowMs: number = Date.now()): Promise<CopiedLog[]> {
  const metas = await store.metas(await store.keys(), nowMs);
  const hashes = await store.readMany(metas.map((m) => m.key));
  return metas.flatMap((m, i) => copyOf(m, hashes[i]!) ?? []);
}

function copyOf(m: LogMeta, hash: Record<string, string>): CopiedLog | null {
  const entries = Object.fromEntries(Object.entries(hash).filter(([f, v]) => parseLogEntry(f, v)).sort(([a], [b]) => (a < b ? -1 : 1)));
  if (m.expiresAt === null || !Object.keys(entries).length) return null;
  const dropped = Number(hash.dropped) || 0;
  return { email: m.email, course: m.offering, last: m.last, expiresAt: m.expiresAt, ...(m.endedAt !== null ? { endedAt: m.endedAt } : {}), ...(dropped ? { dropped } : {}), entries };
}

/** One customer's file: a line per log, so it stays readable without growing much. */
export function serializeLogCopy(customer: string, offerings: ReadonlySet<string>, logs: readonly CopiedLog[]): string {
  const own = logs.filter((l) => offerings.has(l.course)).sort((a, b) => a.course.localeCompare(b.course) || a.email.localeCompare(b.email));
  const head = `{"version":${LOG_COPY_VERSION},"kind":"course-log","customer":${JSON.stringify(customer)},"logs":[`;
  return own.length ? `${head}\n${own.map((l) => JSON.stringify(l)).join(",\n")}\n]}\n` : `${head}]}\n`;
}

export function isLogCopy(raw: unknown): boolean {
  return Boolean(raw) && typeof raw === "object" && (raw as { kind?: unknown }).kind === "course-log";
}

/** A copy, validated as a whole (throws on anything unexpected). */
export function parseLogCopy(text: string): CourseLogCopy {
  const raw = JSON.parse(text) as Partial<CourseLogCopy>;
  if (!isLogCopy(raw) || raw.version !== LOG_COPY_VERSION || typeof raw.customer !== "string" || !Array.isArray(raw.logs)) throw new Error("not a course log copy (version 1)");
  const whole = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n > 0;
  for (const l of raw.logs) {
    if (!l || typeof l.email !== "string" || !l.email.includes("@") || typeof l.course !== "string" || !isSafeSlug(l.course)) throw new Error("a course log copy has a log without a person or a course");
    if (!whole(l.last) || !whole(l.expiresAt) || (l.endedAt !== undefined && !whole(l.endedAt))) throw new Error("a course log copy has a log without its times");
    if (l.dropped !== undefined && !whole(l.dropped)) throw new Error("a course log copy has an unexpected count");
    if (!l.entries || typeof l.entries !== "object" || !Object.entries(l.entries).every(([f, v]) => typeof v === "string" && parseLogEntry(f, v))) throw new Error("a course log copy has an unexpected entry");
  }
  return raw as CourseLogCopy;
}

/** The text of a copy without the logs that are over (DailyCopy.withoutExpired in lib/log-branch.ts). */
export function logCopyWithout(text: string, over: (log: TimedLog) => boolean): string {
  const { customer, logs } = parseLogCopy(text);
  return serializeLogCopy(customer, new Set(logs.map((l) => l.course)), logs.filter((l) => !over({ email: l.email, offering: l.course, last: l.last, expiresAt: l.expiresAt, endedAt: l.endedAt ?? null })));
}

/**
 * Puts a copy back into Redis: only entries that aren't there, so anything newer stays. A log whose
 * year is over by now is not brought back. Safe to run twice. Counts only.
 */
export async function restoreCourseLogs(store: CourseLogStore, copy: CourseLogCopy, opts: { dryRun?: boolean; nowMs?: number } = {}): Promise<{ logs: number; expired: number; added: number }> {
  const now = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  const live = copy.logs.filter((l) => l.expiresAt > now);
  let added = 0;
  for (const l of live) {
    added += opts.dryRun ? Object.keys(l.entries).length : await store.restore({ offering: l.course, email: normalizeEmail(l.email), last: l.last, expiresAt: l.expiresAt, endedAt: l.endedAt, dropped: l.dropped, fields: l.entries });
  }
  return { logs: live.length, expired: copy.logs.length - live.length, added };
}

/** The keys of one person's logs, of all courses or one. `person`: personId of their email. */
export async function logKeysOf(store: CourseLogStore, person: string, offering?: string): Promise<string[]> {
  if (!isPersonId(person)) return [];
  return (await store.keys()).filter((k) => {
    const at = parseLogKey(k);
    return at?.person === person && (!offering || at.offering === offering);
  });
}
