/**
 * Time-limited recordings (#37): lessons stay open, but limited videos (Bunny by default; any video
 * with `limited: true` in videos.yaml) play only until a per-student date.
 *
 *   offering.yaml   access: { recordings: 4 months, from: start | end | joined | later-of-end-or-joined }
 *   students.yaml   - offering: spring-2027
 *                     joined: 2027-05-20          # paid records: the payment day
 *                     recordingsUntil: 2027-10-31 # a manual date; wins over the rule
 *
 * The date is the most generous of the student's grants, capped by `until` (the whole course). All
 * dates are inclusive UTC days. Owners and editors are never limited.
 */
import { addDuration, isIsoCalendarDate } from "@/lib/dates";
import type { OfferingMeta } from "@/lib/offerings";
import { customerOfOffering } from "@/lib/content-roots";
import { isSafeSlug } from "@/lib/slug";
import { loadStudentsForCustomer, normalizeEmail, studentAccessUntil, studentRecordingGrants, type RecordingGrant, type StudentsConfig } from "@/lib/students";

/** A videos.yaml row (or MDX props): limited unless it says otherwise; Bunny is limited by default. */
export function isLimitedVideo(v: { provider: string; limited?: boolean }): boolean {
  return v.limited ?? v.provider === "bunny";
}

/**
 * The last day this student may watch limited recordings, or null when they aren't limited
 * separately (no `access.recordings`, or no date to count from). `until` caps it.
 */
export function recordingsUntil(
  offering: Pick<OfferingMeta, "access" | "startDate" | "endDate">,
  grants: readonly RecordingGrant[],
  until: string | null
): string | null {
  const period = offering.access?.recordings;
  let best: string | null = null;
  if (period) {
    const from = offering.access?.from ?? "later-of-end-or-joined";
    const end = offering.endDate && /^\d{4}-\d{2}-\d{2}$/.test(offering.endDate) ? offering.endDate : undefined;
    for (const g of grants.length ? grants : [{}]) {
      let date: string | undefined = g.recordingsUntil;
      if (!date) {
        const anchor = from === "start" ? offering.startDate :
          from === "end" ? end ?? g.joined : from === "joined" ? g.joined ?? end : [end, g.joined].filter((d): d is string => Boolean(d)).sort().at(-1);
        if (!anchor) continue;
        date = addDuration(anchor, period);
      }
      if (!best || date > best) best = date;
    }
  }
  if (until && (!best || until < best)) return period ? until : null;
  return best;
}

/** True when limited recordings may still play today (`today` is YYYY-MM-DD, UTC). */
export function recordingsOpen(untilDate: string | null, today: string): boolean {
  return untilDate === null || untilDate >= today;
}

export function formatRecordingsDate(isoDay: string): string {
  const ms = Date.parse(`${isoDay}T12:00:00Z`);
  return Number.isNaN(ms) ? isoDay : new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(ms);
}

/** What a limited video shows instead of a player once the viewer's recordings date has passed. */
export function recordingClosedMessage(untilDate: string | null): string {
  return untilDate ? `This recording was available until ${formatRecordingsDate(untilDate)}.` : "This recording is no longer available.";
}

/**
 * The viewer's recordings window for an offering, for the video player; undefined when recordings
 * aren't limited for them (no `access.recordings`, or an owner/editor viewing as themselves).
 */
export function viewerRecordings(
  email: string | undefined,
  offering: Pick<OfferingMeta, "access" | "startDate" | "endDate">,
  students: StudentsConfig,
  offeringSlug: string,
  opts: { canEdit: boolean; today: string; justPaid?: boolean }
): { until: string | null; open: boolean } | undefined {
  if (opts.canEdit || !offering.access?.recordings) return undefined;
  if (offering.access.from === "start" && (!offering.startDate || !isIsoCalendarDate(offering.startDate))) {
    return { until: null, open: false };
  }
  const grants = email ? studentRecordingGrants(students, email, offeringSlug) : [];
  let until = recordingsUntil(offering, grants, email ? studentAccessUntil(students, email, offeringSlug) : null);
  // Paid moments ago (the grant cookie), before the new enrollment record is deployed: a grant that
  // joined today, capped only by the new purchase's own access period, never by an old, expired one.
  if (opts.justPaid && until !== null) {
    const fresh = recordingsUntil(offering, [{ joined: opts.today }], offering.access?.course ? addDuration(opts.today, offering.access.course) : null);
    if (fresh === null || fresh > until) until = fresh;
  }
  return { until, open: recordingsOpen(until, opts.today) };
}

/** For the dashboard: the student's recordings date for an enrolled offering, or null. */
export function emailRecordingsUntil(email: string, offeringSlug: string, offering: Pick<OfferingMeta, "access" | "startDate" | "endDate">): string | null {
  if (!offering.access?.recordings || !isSafeSlug(offeringSlug)) return null;
  const customer = customerOfOffering(offeringSlug);
  if (!customer) return null;
  const students = loadStudentsForCustomer(customer);
  if (!students.students.some((s) => normalizeEmail(s.email) === normalizeEmail(email) && s.offerings.includes(offeringSlug))) return null;
  return viewerRecordings(email, offering, students, offeringSlug, { canEdit: false, today: "0000-00-00" })?.until ?? null;
}
