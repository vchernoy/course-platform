import { liveState, type LiveSession, type LiveState } from "@/lib/live-sessions";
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

/** Every session of an offering, with Zoom details (server-only, after an access check). */
export function offeringSessions(offeringSlug: string): { moduleSlug: string; title: string; firstPage?: string; live: LiveSession }[] {
  return loadOffering(offeringSlug).modules.flatMap((m) =>
    m.live ? [{ moduleSlug: m.slug, title: m.title, firstPage: m.lessons[0]?.slug, live: m.live }] : []
  );
}
