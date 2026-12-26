/**
 * A limit on Stripe Checkout Sessions created per signed-in user (POST /p/<slug>/checkout): at most
 * CHECKOUTS_PER_WINDOW in each CHECKOUT_WINDOW_SECONDS window. Pressing "Pay" again a few times is
 * fine; a script posting the form over and over is stopped.
 *
 * Upstash Redis (lib/redis-env.ts). Without Redis there is no limit, as for the other throttles; when
 * Redis is configured but fails (or doesn't answer within QUICK_REDIS_MS), the answer is "error" (the checkout is not started, like the contact
 * form's throttle in lib/contact-throttle.ts). A checkout that wasn't created gives its slot back.
 *
 * Each window has its own key (the user and the window's number), and a slot is given back to the
 * key it was taken from, so a late give-back never takes a slot from a later window.
 */
import type { Redis } from "@upstash/redis";
import { logErrorText } from "@/lib/log-error";
import { redisFromEnv } from "@/lib/redis-env";

export const CHECKOUTS_PER_WINDOW = 10;
export const CHECKOUT_WINDOW_SECONDS = 10 * 60;

/** The minimum of the Redis API used here (a fake in tests). */
export type CheckoutThrottleStore = Pick<Redis, "eval">;

export function checkoutThrottleStore(): CheckoutThrottleStore | null {
  return redisFromEnv(process.env, { quick: true });
}

const keyOf = (userId: string, nowMs: number) => `ap:checkouts:${userId}:${Math.floor(nowMs / (CHECKOUT_WINDOW_SECONDS * 1000))}`;

// Counts this try and makes sure the window's key expires, returns the count.
const TAKE = 'local n = redis.call("INCR", KEYS[1]) if redis.call("TTL", KEYS[1]) < 0 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end return n';
// Gives one back, only while the key (this window's) still exists and is above zero.
const GIVE_BACK = 'local n = tonumber(redis.call("GET", KEYS[1])) if n and n > 0 then return redis.call("DECR", KEYS[1]) end return 0';

/** `slot` is what to pass to releaseCheckoutSlot when "ok" and no Checkout Session came of it. */
export type CheckoutSlot = { result: "ok" | "limit" | "error"; slot?: string };

/** "ok" (a slot taken, or no Redis), "limit" (nothing left in the window), "error" (Redis failed). */
export async function checkoutThrottle(userId: string, store: CheckoutThrottleStore | null = checkoutThrottleStore(), nowMs: number = Date.now()): Promise<CheckoutSlot> {
  if (!store) return { result: "ok" };
  const key = keyOf(userId, nowMs);
  try {
    // Two windows' worth of life: the key outlives its window a little, never less.
    const n = Number(await store.eval(TAKE, [key], [String(2 * CHECKOUT_WINDOW_SECONDS)]));
    if (!Number.isFinite(n)) return { result: "error" };
    if (n > CHECKOUTS_PER_WINDOW) {
      // Refused tries don't use the window up: the next one is let through as soon as a slot is free.
      await releaseCheckoutSlot(key, store);
      return { result: "limit" };
    }
    return { result: "ok", slot: key };
  } catch (e) {
    console.error(`[checkout] throttle unavailable: ${logErrorText(e)}`);
    return { result: "error" };
  }
}

/** Gives back a slot checkoutThrottle took, to the window it came from. Best effort. */
export async function releaseCheckoutSlot(slot: string | undefined, store: CheckoutThrottleStore | null = checkoutThrottleStore()): Promise<void> {
  if (!store || !slot) return;
  try {
    await store.eval(GIVE_BACK, [slot], []);
  } catch {
    // The slot stays taken until the window is over.
  }
}
