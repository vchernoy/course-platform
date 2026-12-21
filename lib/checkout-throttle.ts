/**
 * A limit on Stripe Checkout Sessions created per signed-in user (POST /p/<slug>/checkout): at most
 * CHECKOUTS_PER_WINDOW in CHECKOUT_WINDOW_SECONDS, counted from the first one. Pressing "Pay" again
 * a few times is fine; a script posting the form over and over is stopped.
 *
 * Upstash Redis (lib/redis-env.ts). Without Redis there is no limit, as for the other throttles; when
 * Redis is configured but fails, the answer is "error" (the checkout is not started, like the contact
 * form's throttle in lib/contact-throttle.ts). A checkout that wasn't created gives its slot back.
 */
import type { Redis } from "@upstash/redis";
import { redisFromEnv } from "@/lib/redis-env";

export const CHECKOUTS_PER_WINDOW = 10;
export const CHECKOUT_WINDOW_SECONDS = 10 * 60;

/** The minimum of the Redis API used here (a fake in tests). */
export type CheckoutThrottleStore = Pick<Redis, "eval" | "decr" | "incr">;

export function checkoutThrottleStore(): CheckoutThrottleStore | null {
  return redisFromEnv();
}

const keyOf = (userId: string) => `ap:checkouts:${userId}`;

// Counts this try, starts the window if it hasn't started (a key without expiry gets one), returns the count.
const TAKE = 'local n = redis.call("INCR", KEYS[1]) if redis.call("TTL", KEYS[1]) < 0 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end return n';

/** "ok" (a slot taken, or no Redis), "limit" (nothing left in the window), "error" (Redis failed). */
export async function checkoutThrottle(userId: string, store: CheckoutThrottleStore | null = checkoutThrottleStore()): Promise<"ok" | "limit" | "error"> {
  if (!store) return "ok";
  try {
    const n = Number(await store.eval(TAKE, [keyOf(userId)], [String(CHECKOUT_WINDOW_SECONDS)]));
    if (!Number.isFinite(n)) return "error";
    if (n > CHECKOUTS_PER_WINDOW) {
      // Refused tries don't use the window up: the next one is let through as soon as a slot is free.
      await releaseCheckoutSlot(userId, store);
      return "limit";
    }
    return "ok";
  } catch (e) {
    console.error(`[checkout] throttle unavailable: ${e instanceof Error ? e.message : "error"}`);
    return "error";
  }
}

/** Gives back the slot checkoutThrottle took, when no Checkout Session came of it. Best effort. */
export async function releaseCheckoutSlot(userId: string, store: CheckoutThrottleStore | null = checkoutThrottleStore()): Promise<void> {
  if (!store) return;
  try {
    // A DECR on a key that expired meanwhile would go negative: undo it.
    if ((await store.decr(keyOf(userId))) < 0) await store.incr(keyOf(userId));
  } catch {
    // The slot stays taken until the window is over.
  }
}
