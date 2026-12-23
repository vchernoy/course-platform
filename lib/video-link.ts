/**
 * Renewing signed Bunny embed links on an open lesson page (client-safe: no keys, no server imports).
 * The server side is POST /api/video-link (lib/video-link-renew.ts); the player is
 * components/mdx/RenewingBunnyPlayer.tsx.
 */

/** What the page sends: names only. The server resolves the library and video from videos.yaml. */
export type RenewVideoLinkInput = { offering: string; lesson: string; assetId: string };

export type RenewVideoLinkResult =
  | { ok: true; src: string; expires: number; serverNowMs: number }
  | { ok: false; message: string };

/** The messages the player shows when a renewal is refused, matching what the page itself would show. */
export const VIDEO_LINK_MESSAGES = {
  /** The session ended: reloading the page would ask the student to sign in. */
  signedOut: "You are signed out. Sign in again to keep watching.",
  /** app/forbidden.tsx */
  forbidden: "You do not have access to this offering.",
  /** app/not-found.tsx */
  notFound: "The page or lesson you requested does not exist or has moved.",
  /** The library is no longer the offering customer's, or no signing key: the page would render a player that can't play. */
  unavailable: "This video is not available right now.",
  /** Several renewals in a row got no answer (offline, server errors): the player stops asking. */
  failed: "The video link could not be renewed. Reload the page to keep watching.",
  /**
   * The player stays silent with a fresh link too. The page can't tell why (an ad blocker, a firewall,
   * a recording Bunny is still encoding), or whether the video plays all the same: the text has to be
   * true next to any video, old or new, working or not.
   */
  notReady: "If the video doesn't start, reload the page or check that nothing blocks it. A recording added today may still be being prepared.",
} as const;

/**
 * When to renew, in seconds before the link expires.
 *
 * - `lead`: renew this long before expiry: 10 minutes or 10% of the TTL, whichever is larger, but
 *   never more than half the TTL (a short TTL, such as the 120 s manual check, would otherwise renew
 *   right after every load).
 * - `margin`: a playing video is swapped only this long before expiry (5% of the TTL, 5 s to 60 s),
 *   to keep the brief reload of a swap as late as possible; a paused one is swapped at `lead`.
 */
export function renewalPlan(ttlSeconds: number): { lead: number; margin: number; minGap: number } {
  const ttl = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : 0;
  const lead = Math.min(Math.max(600, ttl * 0.1), ttl * 0.5);
  const margin = Math.min(lead, Math.min(60, Math.max(5, ttl * 0.05)));
  // At least this long between two successful renewals, whatever the clocks say: a renewal can
  // never turn into a loop.
  const minGap = Math.min(lead, 30);
  return { lead, margin, minGap };
}

/**
 * The link's expiry on this browser's clock (ms): the time left on the server's clock when it
 * answered, counted from now. Independent of how far this browser's clock is off; it errs late only
 * by the time between signing and this call (page load or request latency).
 */
export function localExpiryMs(expires: number, serverNowMs: number, clientNowMs: number): number {
  return clientNowMs + (expires * 1000 - serverNowMs);
}

/** The embed URL to load when resuming at `seconds` (Bunny's `t` start-time parameter; also seeked via player.js). */
export function withStartTime(src: string, seconds: number): string {
  const t = Math.floor(seconds);
  if (!(t > 0)) return src;
  const url = new URL(src);
  url.searchParams.set("t", String(t));
  return url.toString();
}
