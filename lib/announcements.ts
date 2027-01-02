import fs from "fs";
import path from "path";
import { offeringDir, readContentFile } from "@/lib/content-roots";
import { parseOpensAt } from "@/lib/offering-release";
import { parseYaml } from "@/lib/parse-yaml";
import { assertSafeSlug } from "@/lib/slug";

/**
 * Course announcements (#60), in `content/offerings/<slug>/announcements.yaml` (a private content
 * repository): "Lesson 3 moves to Sunday", "Homework for Saturday". Shown to enrolled students and
 * editors on the course page (newest first) and, as titles, on the dashboard card. Each one can
 * start later (`date` in the future) and end on its own (`until`); `draft: true` shows it to editors
 * only.
 *
 *   announcements:
 *     - id: lesson-3-moved
 *       date: 2027-01-12
 *       title: Lesson 3 moves to Sunday
 *       body: |
 *         Same time, 9:00 PT. The Zoom link is on the lesson page.
 *       until: 2027-01-18
 */
export type Announcement = {
  id: string;
  title: string;
  /** Markdown (no MDX components); Russian notes allowed. */
  body?: string;
  /** When it appears (date, or date-time with an offset); also its sort key. */
  date: string;
  dateMs: number;
  /** Last moment it is shown: a date alone means through the end of that day (UTC). */
  until?: string;
  untilMs?: number;
  draft?: boolean;
};

export type AnnouncementState = "shown" | "scheduled" | "expired" | "draft";

const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

function dateValue(raw: unknown): string {
  // YAML turns an unquoted 2027-01-12 into a Date at midnight UTC.
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw.toISOString().replace(/T00:00:00\.000Z$/, "");
  return typeof raw === "string" ? raw.trim() : "";
}

export function validateAnnouncementsContent(raw: unknown): Announcement[] {
  if (raw === null || raw === undefined) return [];
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("announcements.yaml: must be a mapping with announcements:");
  const list = (raw as Record<string, unknown>).announcements;
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw new Error("announcements.yaml: announcements must be a list");
  const seen = new Set<string>();
  return list.map((item, i) => {
    const w = `announcements.yaml: announcements[${i}]`;
    if (item === null || typeof item !== "object" || Array.isArray(item)) throw new Error(`${w} must be a mapping`);
    const r = item as Record<string, unknown>;
    if (typeof r.id !== "string" || !ID_RE.test(r.id)) throw new Error(`${w}.id is required: lowercase letters, digits and hyphens`);
    if (seen.has(r.id)) throw new Error(`${w}.id "${r.id}" is used twice`);
    seen.add(r.id);
    if (typeof r.title !== "string" || !r.title.trim() || r.title.length > 200) throw new Error(`${w}.title is required (up to 200 characters)`);
    const date = dateValue(r.date);
    const dateMs = parseOpensAt(date);
    if (dateMs === null) throw new Error(`${w}.date must be a date (YYYY-MM-DD) or a date-time with an offset`);
    const out: Announcement = { id: r.id, title: r.title.trim(), date, dateMs };
    if (r.body !== undefined) {
      if (typeof r.body !== "string" || r.body.length > 20_000) throw new Error(`${w}.body must be text`);
      if (r.body.trim()) out.body = r.body;
    }
    if (r.until !== undefined) {
      const until = dateValue(r.until);
      const ms = parseOpensAt(until);
      if (ms === null) throw new Error(`${w}.until must be a date (YYYY-MM-DD) or a date-time with an offset`);
      out.until = until;
      out.untilMs = /^\d{4}-\d{2}-\d{2}$/.test(until) ? ms + 24 * 3600_000 : ms;
      if (out.untilMs <= dateMs) throw new Error(`${w}.until must be after date`);
    }
    if (r.draft !== undefined) {
      if (typeof r.draft !== "boolean") throw new Error(`${w}.draft must be true or false`);
      if (r.draft) out.draft = true;
    }
    return out;
  });
}

export function announcementState(a: Announcement, nowMs: number): AnnouncementState {
  // Expiry first: an expired announcement is gone for everyone, drafts included.
  if (a.untilMs !== undefined && nowMs >= a.untilMs) return "expired";
  if (a.draft) return "draft";
  if (a.dateMs > nowMs) return "scheduled";
  return "shown";
}

/**
 * What one viewer sees, newest first: students the shown ones; editors (`showUnreleased`) also
 * drafts and scheduled ones, marked. Expired ones are gone for everyone.
 */
export function announcementsForViewer(
  all: readonly Announcement[],
  opts: { showUnreleased: boolean; nowMs?: number }
): (Announcement & { state: AnnouncementState })[] {
  const now = opts.nowMs ?? Date.now();
  return all
    .map((a) => ({ ...a, state: announcementState(a, now) }))
    .filter((a) => a.state === "shown" || (opts.showUnreleased && (a.state === "draft" || a.state === "scheduled")))
    .sort((a, b) => b.dateMs - a.dateMs);
}

/** The offering's announcements.yaml; [] when there is none. Server-only. */
export function loadOfferingAnnouncements(offeringSlug: string): Announcement[] {
  assertSafeSlug("offeringSlug", offeringSlug);
  const dir = offeringDir(offeringSlug);
  if (!dir) return [];
  const file = path.join(/*turbopackIgnore: true*/ dir, "announcements.yaml");
  if (!fs.existsSync(/*turbopackIgnore: true*/ file)) return [];
  return validateAnnouncementsContent(parseYaml(readContentFile(file)));
}
