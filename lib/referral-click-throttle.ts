/**
 * Daily limits on counting referral link clicks (lib/referral-visit.ts), in the same Upstash Redis and
 * with the same mechanism as the contact form (lib/contact-throttle.ts): one counter per UTC day each
 * (INCR + EXPIRE), checked before the click counters are written and before the referrer is looked up.
 *
 * - per IP address, all links together (an IPv6 address counts by its /64);
 * - per link (course and referrer).
 *
 * Only the counting stops: the page opens as usual, and the click still counts for a purchase
 * (lib/referral-attribution.ts). Keys hold an HMAC of the address (contactHashSecret), never the
 * address itself.
 */
import { createHmac } from "node:crypto";
import { ipBucket, takeThrottleSlots, type ThrottleStore } from "@/lib/contact-throttle";

/** Clicks counted a day per IP address (IPv6: per /64); a class or an office may share one. */
export const CLICK_IP_DAILY_LIMIT = 60;
/** Clicks counted a day per link: more than a popular post brings. */
export const CLICK_LINK_DAILY_LIMIT = 1000;

export type ReferralClickWho = { offering: string; referrer: string; ip: string | null };

/** The client's address as the platform's proxy reports it (Vercel sets x-forwarded-for). */
export function clientIp(h: Pick<Headers, "get">): string | null {
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || null;
}

/** The Redis keys and limits for one click, in the order they are taken. */
export function referralClickSlots(who: ReferralClickWho, atIso: string, secret: string): { key: string; limit: number }[] {
  const day = atIso.slice(0, 10);
  const mac = createHmac("sha256", secret).update(`ip:${ipBucket(who.ip)}`).digest("hex").slice(0, 32);
  return [
    { key: `ap:r:ip:${mac}:${day}`, limit: CLICK_IP_DAILY_LIMIT },
    { key: `ap:r:link:${who.offering}:${who.referrer}:${day}`, limit: CLICK_LINK_DAILY_LIMIT },
  ];
}

/** "ok" (a slot of each limit taken), "limit" (nothing taken), or "error" (Redis failed; nothing taken). */
export async function referralClickThrottle(who: ReferralClickWho, atIso: string, store: ThrottleStore, secret: string): Promise<"ok" | "limit" | "error"> {
  return takeThrottleSlots(referralClickSlots(who, atIso, secret), store, "referrals");
}
