import { createHmac, timingSafeEqual } from "crypto";

/**
 * Personal calendar subscriptions: /api/calendar/<offering>/<token>. Calendar apps (Google, Apple,
 * Outlook) fetch the feed on their own, without the person's sign-in, so the link itself carries a
 * signed token for one Clerk user and one offering. Each fetch checks again that the person may still
 * open the offering, so a refund or an ended enrollment stops the feed. Rotating CALENDAR_FEED_SECRET
 * revokes every link at once.
 *
 * The secret is CALENDAR_FEED_SECRET, or else the Clerk secret key, domain-separated so the token can
 * never be mistaken for anything Clerk signs.
 */

const USER_ID = /^user_[A-Za-z0-9]{10,64}$/;

export function calendarFeedSecret(env: Record<string, string | undefined> = process.env): string | null {
  const own = env.CALENDAR_FEED_SECRET?.trim();
  if (own) return `own:${own}`;
  const clerk = env.CLERK_SECRET_KEY?.trim();
  return clerk ? `clerk:${clerk}` : null;
}

function signature(secret: string, offeringSlug: string, userId: string): string {
  return createHmac("sha256", `course-platform calendar feed v1:${secret}`).update(`${offeringSlug}|${userId}`).digest("base64url");
}

/** `<userId>.<signature>`: no email in the link (it ends up in calendar providers' logs). Null for an unexpected user id. */
export function signFeedToken(secret: string, offeringSlug: string, userId: string): string | null {
  if (!USER_ID.test(userId)) return null;
  return `${userId}.${signature(secret, offeringSlug, userId)}`;
}

/** The Clerk user id the token was made for, or null when it isn't a valid token for this offering. */
export function verifyFeedToken(secret: string | null, offeringSlug: string, token: string | undefined): string | null {
  if (!secret || !token || token.length > 200) return null;
  const dot = token.indexOf(".");
  if (dot < 0) return null;
  const userId = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!USER_ID.test(userId) || !/^[A-Za-z0-9_-]{43}$/.test(sig)) return null;
  const expected = Buffer.from(signature(secret, offeringSlug, userId));
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected) ? userId : null;
}

/** The https feed link and its webcal:// twin (Apple Calendar and Outlook subscribe on a click). */
export function feedUrls(siteOrigin: string, offeringSlug: string, token: string): { https: string; webcal: string; google: string } {
  const https = `${siteOrigin}/api/calendar/${offeringSlug}/${token}`;
  const webcal = https.replace(/^https?:\/\//, "webcal://");
  // Google Calendar's "add by URL" page, prefilled.
  const google = `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`;
  return { https, webcal, google };
}
