import { liveState, sessionsCalendar, type LiveSession, type LiveState } from "@/lib/live-sessions";
import { loadOffering } from "@/lib/offerings";

/**
 * A lesson's live session with its Zoom details, while it hasn't ended; null otherwise. Server-only,
 * and only after the caller checked that the viewer may open the offering: the viewer offering
 * (offeringForViewer) never carries Zoom details.
 */
export function currentLiveSession(offeringSlug: string, moduleSlug: string, nowMs = Date.now()): { live: LiveSession; state: Exclude<LiveState, "ended"> } | null {
  const live = loadOffering(offeringSlug).modules.find((m) => m.slug === moduleSlug)?.live;
  if (!live) return null;
  const state = liveState(live, nowMs);
  return state === "ended" ? null : { live, state };
}

/**
 * Every session of an offering, with Zoom details (server-only, after an access check). `firstPage`,
 * which the calendar links to, skips hidden pages: their address is "not found" for students.
 */
export function offeringSessions(offeringSlug: string): { moduleSlug: string; title: string; firstPage?: string; live: LiveSession }[] {
  return loadOffering(offeringSlug).modules.flatMap((m) =>
    m.live ? [{ moduleSlug: m.slug, title: m.title, firstPage: m.lessons.find((l) => !l.draft)?.slug, live: m.live }] : []
  );
}

/**
 * The .ics of an offering's sessions with Zoom details, drafts left out; `moduleSlug` narrows it to
 * one session (null when that lesson has none). Server-only, after an access check.
 */
export function offeringCalendar(
  offeringSlug: string,
  siteOrigin: string,
  opts: { moduleSlug?: string; refreshHours?: number } = {}
): string | null {
  const offering = loadOffering(offeringSlug);
  const drafts = new Set(offering.modules.filter((m) => m.draft).map((m) => m.slug));
  let sessions = offeringSessions(offeringSlug).filter((s) => !drafts.has(s.moduleSlug));
  if (opts.moduleSlug !== undefined) {
    sessions = sessions.filter((s) => s.moduleSlug === opts.moduleSlug);
    if (!sessions.length) return null;
  }
  return sessionsCalendar({ offeringSlug, offeringTitle: offering.title, siteOrigin, sessions, withZoom: true, refreshHours: opts.refreshHours });
}
