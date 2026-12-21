/**
 * Daily limits of the "Notify me about the next class" form (app/api/subscribe/route.ts), in the same
 * Upstash Redis and with the same mechanism as the contact form (lib/contact-throttle.ts): one
 * counter per UTC day each (INCR + EXPIRE), checked before any Kit or GitHub call.
 *
 * - anonymous (typed email): per customer (all its sites together), per IP address (an IPv6 address
 *   counts by its /64), per email;
 * - signed in (verified email): their own per-account and per-customer allowance, so anonymous
 *   traffic can't use up what signed-in people have.
 *
 * A refused try gives back the counters taken before it. Keys hold HMACs (a server secret, see
 * contactHashSecret), never an email or an IP address.
 */
import { createHmac } from "node:crypto";
import { ipBucket, takeThrottleSlots, type ThrottleStore } from "@/lib/contact-throttle";
import { normalizeEmail } from "@/lib/students";

/** Sign-ups a day per email address (anonymous). */
export const SUBSCRIBE_EMAIL_DAILY_LIMIT = 3;
/** Anonymous sign-ups a day per IP address (IPv6: per /64). */
export const SUBSCRIBE_IP_DAILY_LIMIT = 10;
/** Signed-in sign-ups a day per account. */
export const SUBSCRIBE_ACCOUNT_DAILY_LIMIT = 20;
/** Sign-ups a day per customer (all its sites), anonymous and signed-in counted apart. */
export const SUBSCRIBE_CUSTOMER_DAILY_LIMIT = 200;

export type SubscribeThrottleWho = { customer: string; ip: string | null; email: string; verified: boolean };

/** The Redis keys and limits for one sign-up, in the order they are taken. */
export function subscribeThrottleSlots(who: SubscribeThrottleWho, atIso: string, secret: string): { key: string; limit: number }[] {
  const day = atIso.slice(0, 10);
  const mac = (s: string) => createHmac("sha256", secret).update(s).digest("hex").slice(0, 32);
  const em = mac(`em:${normalizeEmail(who.email)}`);
  if (who.verified) {
    return [
      { key: `ap:s:v:cust:${who.customer}:${day}`, limit: SUBSCRIBE_CUSTOMER_DAILY_LIMIT },
      { key: `ap:s:v:acct:${em}:${day}`, limit: SUBSCRIBE_ACCOUNT_DAILY_LIMIT },
    ];
  }
  return [
    { key: `ap:s:a:cust:${who.customer}:${day}`, limit: SUBSCRIBE_CUSTOMER_DAILY_LIMIT },
    { key: `ap:s:a:ip:${mac(`ip:${ipBucket(who.ip)}`)}:${day}`, limit: SUBSCRIBE_IP_DAILY_LIMIT },
    { key: `ap:s:a:em:${em}:${day}`, limit: SUBSCRIBE_EMAIL_DAILY_LIMIT },
  ];
}

/** "ok" (a slot of each limit taken), "limit" (nothing taken), or "error" (Redis failed; nothing taken). */
export async function subscribeThrottle(who: SubscribeThrottleWho, atIso: string, store: ThrottleStore, secret: string): Promise<"ok" | "limit" | "error"> {
  return takeThrottleSlots(subscribeThrottleSlots(who, atIso, secret), store, "subscribe");
}
