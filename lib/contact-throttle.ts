/**
 * Daily limits of the site contact form (lib/contact.ts), in Upstash Redis like Help questions
 * (lib/question-throttle.ts, same env and store): per site (everyone together), per IP address and
 * per email, one counter per UTC day each (INCR + EXPIRE). Checked before any GitHub call or email.
 * A refused try is taken back at once (and the counters taken before it), a failed send by
 * releaseContactThrottle, so the counters stay "recorded + in flight".
 *
 * Without Redis the form takes signed-in visitors only (the caller decides); a Redis error is
 * reported as "error" so the caller can do the same. No email or IP address in any key: a hash.
 */
import { createHash } from "node:crypto";
import { EMAIL_DAILY_LIMIT, IP_DAILY_LIMIT, SITE_DAILY_LIMIT } from "@/lib/contact";
import { throttleStore, type ThrottleStore } from "@/lib/question-throttle";
import { normalizeEmail } from "@/lib/students";

export { throttleStore, type ThrottleStore };

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);
const TTL = 2 * 24 * 3600;

/** The Redis keys and limits for one message, in the order they are taken. */
export function contactThrottleSlots(site: string, ip: string | null, email: string, atIso: string): { key: string; limit: number }[] {
  const day = atIso.slice(0, 10);
  return [
    { key: `ap:c:site:${site}:${day}`, limit: SITE_DAILY_LIMIT },
    // Requests without a client address share one bucket: they are still limited, together.
    { key: `ap:c:ip:${hash(`ip:${ip ?? "unknown"}`)}:${day}`, limit: IP_DAILY_LIMIT },
    { key: `ap:c:em:${hash(normalizeEmail(email))}:${day}`, limit: EMAIL_DAILY_LIMIT },
  ];
}

async function giveBack(store: ThrottleStore, keys: readonly string[]): Promise<void> {
  for (const k of keys) {
    try {
      // A DECR on a key that expired meanwhile would go negative: undo it.
      if ((await store.decr(k)) < 0) await store.incr(k);
    } catch {
      // Best effort: the key expires on its own.
    }
  }
}

/** "ok" (a slot of each limit taken), "limit" (nothing taken), or "error" (Redis failed; nothing taken). */
export async function contactThrottle(
  site: string,
  ip: string | null,
  email: string,
  atIso: string,
  store: ThrottleStore
): Promise<"ok" | "limit" | "error"> {
  const taken: string[] = [];
  for (const { key, limit } of contactThrottleSlots(site, ip, email, atIso)) {
    let count: number;
    try {
      count = await store.incr(key);
      taken.push(key);
      // Every time, not only after the first INCR: a lost EXPIRE must not keep the key forever.
      await store.expire(key, TTL);
    } catch (e) {
      console.error(`[contact] throttle unavailable: ${e instanceof Error ? e.message : "error"}`);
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

/** Gives back the slots contactThrottle took, when the message could not be recorded. */
export async function releaseContactThrottle(site: string, ip: string | null, email: string, atIso: string, store: ThrottleStore): Promise<void> {
  await giveBack(
    store,
    contactThrottleSlots(site, ip, email, atIso).map((s) => s.key)
  );
}
