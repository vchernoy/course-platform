import { isIsoCalendarDate } from "@/lib/dates";
import type { LessonMeta, ModuleMeta, OfferingMeta } from "@/lib/offerings";
import { withoutZoom } from "@/lib/live-sessions";

/**
 * Draft and scheduled pages (#48). A module or a lesson in offering.yaml may set:
 * - `draft: true` — hidden from students until the flag is removed;
 * - `opensAt: 2027-01-10` or `opensAt: 2027-01-10T09:00:00-08:00` — hidden until that moment.
 *   A date alone means midnight UTC; give a time with an offset for an exact moment.
 * A module's setting applies to all its pages. Owners and editors of the offering see everything,
 * marked with a badge, so they can review a page before students can open it.
 */
export type ReleaseFields = { draft?: boolean; opensAt?: string };

export type ReleaseState =
  | { state: "open" }
  | { state: "draft" }
  | { state: "scheduled"; opensAt: string };

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** Milliseconds since the epoch, or null when the value is not a date or a date-time with an offset. */
export function parseOpensAt(value: string): number | null {
  const v = value.trim();
  if (!DATE_ONLY.test(v) && !DATE_TIME.test(v)) return null;
  // Reject impossible calendar dates (Date.parse would roll 2027-02-30 over to March).
  if (!isIsoCalendarDate(v.slice(0, 10))) return null;
  const ms = Date.parse(DATE_ONLY.test(v) ? `${v}T00:00:00Z` : v);
  return Number.isNaN(ms) ? null : ms;
}

/** Validates the optional `draft` / `opensAt` fields of a module or lesson in offering.yaml. */
export function parseReleaseFields(raw: Record<string, unknown>, where: string, file = "offering.yaml"): ReleaseFields {
  const out: ReleaseFields = {};
  const at = where ? `${where}.` : "";
  if (raw.draft !== undefined) {
    if (typeof raw.draft !== "boolean") throw new Error(`${file}: ${at}draft must be true or false`);
    if (raw.draft) out.draft = true;
  }
  if (raw.opensAt !== undefined) {
    // YAML parses an unquoted 2027-01-10 as a Date (midnight UTC); keep it as the date string.
    const value = raw.opensAt instanceof Date && !Number.isNaN(raw.opensAt.getTime())
      ? raw.opensAt.toISOString().replace(/T00:00:00\.000Z$/, "")
      : typeof raw.opensAt === "string" ? raw.opensAt.trim() : "";
    if (parseOpensAt(value) === null) {
      throw new Error(`${file}: ${at}opensAt must be a date (YYYY-MM-DD) or a date-time with an offset (2027-01-10T09:00:00-08:00)`);
    }
    out.opensAt = value;
  }
  return out;
}

/** The later of two opensAt values. */
export function laterOpensAt(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return parseOpensAt(a)! >= parseOpensAt(b)! ? a : b;
}

/** Whether a page is open now, given its own and its module's settings. */
export function releaseState(mod: ReleaseFields, lesson: ReleaseFields, nowMs: number): ReleaseState {
  if (mod.draft || lesson.draft) return { state: "draft" };
  const opensAt = laterOpensAt(mod.opensAt, lesson.opensAt);
  if (opensAt && parseOpensAt(opensAt)! > nowMs) return { state: "scheduled", opensAt };
  return { state: "open" };
}

/** A lesson as one viewer sees it: `release` is set (for owners and editors) on pages students can't open yet. */
export type ViewerLesson = LessonMeta & { release?: Exclude<ReleaseState, { state: "open" }> };
export type ViewerModule = Omit<ModuleMeta, "lessons"> & { lessons: ViewerLesson[] };
export type ViewerOffering = Omit<OfferingMeta, "modules"> & { modules: ViewerModule[] };

/**
 * The offering as one viewer may see it. Students get only open pages (modules without any open
 * page disappear); owners and editors (`showUnreleased`) get every page, with unreleased ones marked.
 */
export function offeringForViewer(offering: OfferingMeta, opts: { showUnreleased: boolean; nowMs?: number }): ViewerOffering {
  const now = opts.nowMs ?? Date.now();
  const modules: ViewerModule[] = [];
  for (const mod of offering.modules) {
    const lessons: ViewerLesson[] = [];
    for (const lesson of mod.lessons) {
      const r = releaseState(mod, lesson, now);
      if (r.state === "open") lessons.push(lesson);
      else if (opts.showUnreleased) lessons.push({ ...lesson, release: r });
    }
    // Zoom details never travel with the offering (it reaches client components such as the
    // sidebar); the lesson page and the calendar read them on the server after an access check.
    if (lessons.length > 0) modules.push(withoutZoom({ ...mod, lessons }));
  }
  return { ...offering, modules };
}

/** Modules listed on the public page: everything except drafts (scheduled modules are part of the syllabus). */
export function modulesForLanding(offering: OfferingMeta): ModuleMeta[] {
  return offering.modules
    .filter((m) => !m.draft)
    .map((m) => withoutZoom({ ...m, lessons: m.lessons.filter((l) => !l.draft) }))
    .filter((m) => m.lessons.length > 0);
}
