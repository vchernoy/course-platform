/**
 * Renewing signed Bunny embed links on an open lesson page (client-safe: no keys, no server imports).
 * The server side is lib/video-link-actions.ts; the player is components/mdx/RenewingBunnyPlayer.tsx.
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
export function renewalPlan(ttlSeconds: number): { lead: number; margin: number } {
  const ttl = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : 0;
  const lead = Math.min(Math.max(600, ttl * 0.1), ttl * 0.5);
  const margin = Math.min(lead, Math.min(60, Math.max(5, ttl * 0.05)));
  return { lead, margin };
}

/**
 * The link's expiry on this browser's clock (ms). `expires` is the server's Unix time; when the
 * browser's clock is behind the server's, the server-relative estimate is earlier and wins, so the
 * link is never renewed late because of clock skew.
 */
export function localExpiryMs(expires: number, serverNowMs: number, clientNowMs: number): number {
  return Math.min(expires * 1000, clientNowMs + (expires * 1000 - serverNowMs));
}

/** The embed URL to load when resuming at `seconds` (Bunny's `t` start-time parameter; also seeked via player.js). */
export function withStartTime(src: string, seconds: number): string {
  const t = Math.floor(seconds);
  if (!(t > 0)) return src;
  const url = new URL(src);
  url.searchParams.set("t", String(t));
  return url.toString();
}
