/**
 * Daily limits of the site contact form (lib/contact.ts) in Upstash Redis, the same env and store as
 * Help questions (lib/question-throttle.ts). One counter per UTC day each (INCR + EXPIRE), checked
 * before any GitHub call or email:
 *
 * - anonymous (typed email): per site, per customer (all its sites together), per IP address (an
 *   IPv6 address counts by its /64, which one subscriber usually holds whole), per email;
 * - signed in (verified email): their own per-site and per-customer allowance and per-email limit,
 *   so anonymous spam can't use up what students have.
 *
 * A refused try gives back the counters taken before it; releaseContactThrottle gives back a try
 * that wasn't recorded. Keys hold HMACs (a server secret, see contactHashSecret), never an email or
 * an IP address: a plain hash of an IPv4 address is reversed by trying all of them.
 */
import { createHmac } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";
import {
  ANON_CUSTOMER_DAILY_LIMIT,
  ANON_SITE_DAILY_LIMIT,
  EMAIL_DAILY_LIMIT,
  IP_DAILY_LIMIT,
  VERIFIED_CUSTOMER_DAILY_LIMIT,
  VERIFIED_SITE_DAILY_LIMIT,
} from "@/lib/contact";
import { logErrorText } from "@/lib/log-error";
import { throttleStore, type ThrottleStore } from "@/lib/question-throttle";
import { referralSecret } from "@/lib/referral-attribution";
import { normalizeEmail } from "@/lib/students";

export { throttleStore, type ThrottleStore };

type Env = Record<string, string | undefined>;
const TTL = 2 * 24 * 3600;

/**
 * The key for hashing emails and IP addresses: the platform's server secret, derived like the
 * referral signatures (REFERRAL_SECRET, else the Clerk secret key), domain-separated. Null without
 * one: the caller then treats Redis as missing (anonymous visitors are asked to sign in).
 */
export function contactHashSecret(env: Env = process.env): string | null {
  const secret = referralSecret(env);
  return secret ? `course-platform contact throttle v1:${secret}` : null;
}

/** What one IP limit counts: an IPv4 address whole, an IPv6 address by its /64 prefix. */
export function ipBucket(raw: string | null): string {
  let ip = (raw ?? "").trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) ip = mapped[1]!;
  if (isIPv4(ip)) return `v4:${ip}`;
  if (!isIPv6(ip)) return "unknown"; // still limited, all together
  // An embedded IPv4 tail (a.b.c.d) stands for two groups; it is in the low 64 bits.
  const split = (part: string) => (part ? part.split(":").flatMap((g) => (g.includes(".") ? ["0", "0"] : [g])) : []);
  const [head, tail = ""] = ip.toLowerCase().split("::") as [string, string?];
  const left = split(head);
  const right = ip.includes("::") ? split(tail) : [];
  const groups = ip.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `v6:${groups
    .slice(0, 4)
    .map((g) => parseInt(g || "0", 16).toString(16))
    .join(":")}::/64`;
}

export type ContactThrottleWho = { site: string; customer: string; ip: string | null; email: string; verified: boolean };

/** The Redis keys and limits for one message, in the order they are taken. */
export function contactThrottleSlots(who: ContactThrottleWho, atIso: string, secret: string): { key: string; limit: number }[] {
  const day = atIso.slice(0, 10);
  const mac = (s: string) => createHmac("sha256", secret).update(s).digest("hex").slice(0, 32);
  if (who.verified) {
    return [
      { key: `ap:c:v:cust:${who.customer}:${day}`, limit: VERIFIED_CUSTOMER_DAILY_LIMIT },
      { key: `ap:c:v:site:${who.site}:${day}`, limit: VERIFIED_SITE_DAILY_LIMIT },
      { key: `ap:c:v:em:${mac(`em:${normalizeEmail(who.email)}`)}:${day}`, limit: EMAIL_DAILY_LIMIT },
    ];
  }
  return [
    { key: `ap:c:a:cust:${who.customer}:${day}`, limit: ANON_CUSTOMER_DAILY_LIMIT },
    { key: `ap:c:a:site:${who.site}:${day}`, limit: ANON_SITE_DAILY_LIMIT },
    { key: `ap:c:a:ip:${mac(`ip:${ipBucket(who.ip)}`)}:${day}`, limit: IP_DAILY_LIMIT },
    { key: `ap:c:a:em:${mac(`em:${normalizeEmail(who.email)}`)}:${day}`, limit: EMAIL_DAILY_LIMIT },
  ];
}

export async function giveBack(store: ThrottleStore, keys: readonly string[]): Promise<void> {
  for (const k of keys) {
    try {
      // A DECR on a key that expired meanwhile would go negative: undo it.
      if ((await store.decr(k)) < 0) await store.incr(k);
    } catch {
      // Best effort: the key expires on its own.
    }
  }
}

/**
 * Takes one slot of each counter in order: "ok" (all taken), "limit" (one is full; nothing stays
 * taken) or "error" (the store failed; nothing stays taken). `label` names the caller in the log.
 */
export async function takeThrottleSlots(slots: readonly { key: string; limit: number }[], store: ThrottleStore, label: string): Promise<"ok" | "limit" | "error"> {
  const taken: string[] = [];
  for (const { key, limit } of slots) {
    let count: number;
    try {
      count = await store.incr(key);
      taken.push(key);
      // Every time, not only after the first INCR: a lost EXPIRE must not keep the key forever.
      await store.expire(key, TTL);
    } catch (e) {
      console.error(`[${label}] throttle unavailable: ${logErrorText(e)}`);
      await giveBack(store, taken);
      return "error";
    }
    if (count > limit) {
      await giveBack(store, taken);
      return "limit";
    }
  }
  return "ok";
}

/** "ok" (a slot of each limit taken), "limit" (nothing taken), or "error" (Redis failed; nothing taken). */
export async function contactThrottle(who: ContactThrottleWho, atIso: string, store: ThrottleStore, secret: string): Promise<"ok" | "limit" | "error"> {
  return takeThrottleSlots(contactThrottleSlots(who, atIso, secret), store, "contact");
}

/** Gives back the slots contactThrottle took, when the message was not recorded. */
export async function releaseContactThrottle(who: ContactThrottleWho, atIso: string, store: ThrottleStore, secret: string): Promise<void> {
  await giveBack(
    store,
    contactThrottleSlots(who, atIso, secret).map((s) => s.key)
  );
}
