/**
 * How long access to a course lasts, `access:` in offering.yaml, e.g. `access: { course: 3 months }`.
 * lib/recordings.ts works out one student's dates from it.
 */
import { isIsoCalendarDate, parseDuration, type Duration } from "@/lib/dates";
import type { OfferingEnrollment } from "@/lib/offering-enrollment";
import type { KnownKeys } from "@/lib/yaml-keys";

export type RecordingsFrom = "start" | "end" | "joined" | "later-of-end-or-joined";
const RECORDINGS_FROM = new Set<RecordingsFrom>(["start", "end", "joined", "later-of-end-or-joined"]);

export type OfferingAccessLength = {
  course?: Duration;
  /** How long limited recordings stay open (#37; lib/recordings.ts). None: not limited separately. */
  recordings?: Duration;
  /** What the recordings period counts from. Default later-of-end-or-joined. */
  from?: RecordingsFrom;
};

/** The keys of `access:`. */
export const ACCESS_LENGTH_KEYS: KnownKeys<keyof OfferingAccessLength> = {
  name: "an access",
  keys: { course: true, recordings: true, from: true },
};

/** The course's other fields that the rules look at. */
type CourseDates = { startDate?: string; endDate?: string; enrollment?: Pick<OfferingEnrollment, "status"> };

function prefix(msg: string) {
  return `offering.yaml: ${msg}`;
}

export function parseAccessLength(raw: unknown, course: CourseDates): OfferingAccessLength | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(prefix("access must be a mapping, e.g. access: { course: 3 months }"));
  }
  const a = raw as Record<string, unknown>;
  const access: OfferingAccessLength = {};
  if (a.course !== undefined) {
    const length = parseDuration(a.course);
    if (!length) throw new Error(prefix('access.course must be a length like "3 months", "90 days" or "1 year"'));
    access.course = length;
  }
  if (a.recordings !== undefined) {
    const length = parseDuration(a.recordings);
    if (!length) throw new Error(prefix('access.recordings must be a length like "4 months", "90 days" or "6 weeks"'));
    access.recordings = length;
  }
  if (a.from !== undefined) {
    if (typeof a.from !== "string" || !RECORDINGS_FROM.has(a.from.trim() as RecordingsFrom)) {
      throw new Error(prefix("access.from must be start, end, joined or later-of-end-or-joined"));
    }
    if (!access.recordings) throw new Error(prefix("access.from needs access.recordings (how long recordings stay open)"));
    access.from = a.from.trim() as RecordingsFrom;
  }
  requireCountedDate(access, course);
  return Object.keys(access).length ? access : undefined;
}

/** The date that the recordings period counts from must be in the file, unless it is the day a student joined. */
function requireCountedDate(access: OfferingAccessLength, course: CourseDates): void {
  if (access.from === "start") {
    const awaitingSchedule = !course.startDate && course.enrollment?.status === "waitlist";
    if (!awaitingSchedule && (!course.startDate || !isIsoCalendarDate(course.startDate))) {
      throw new Error(prefix("access.recordings counted from the course's start needs startDate as YYYY-MM-DD"));
    }
  } else if (access.recordings && access.from !== "joined" && !(course.endDate && isIsoCalendarDate(course.endDate))) {
    throw new Error(prefix(`access.recordings counted from the course's end needs endDate as YYYY-MM-DD (or access.from: joined)`));
  }
}
