/**
 * A limit on Stripe Checkout Sessions created per signed-in user (POST /p/<slug>/checkout): at most
 * CHECKOUTS_PER_WINDOW in each CHECKOUT_WINDOW_SECONDS window. Pressing "Pay" again a few times is
 * fine; a script posting the form over and over is stopped.
 *
 * Upstash Redis (lib/redis-env.ts). Without Redis there is no limit, as for the other throttles; when
 * Redis is configured but fails (or doesn't answer within QUICK_REDIS_MS), the answer is "error" (the checkout is not started, like the contact
 * form's throttle in lib/contact-throttle.ts). A checkout that wasn't created gives its slot back.
 *
 * Each window has its own key (the user and the window's number), a set with one member per try, and
 * a slot is given back to the key it was taken from, so a late give-back never takes a slot from a
 * later window. Giving back removes that try's own member, so it is safe when Redis didn't answer and
 * the try may or may not have been counted.
 */
import { randomUUID } from "node:crypto";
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

const keyOf = (userId: string, nowMs: number) => `ap:checkout-tries:${userId}:${Math.floor(nowMs / (CHECKOUT_WINDOW_SECONDS * 1000))}`;

// Counts this try (ARGV[2]) and makes sure the window's key expires, returns the count.
const TAKE = 'redis.call("SADD", KEYS[1], ARGV[2]) if redis.call("TTL", KEYS[1]) < 0 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end return redis.call("SCARD", KEYS[1])';
// Gives one try back; nothing happens when it isn't there.
const GIVE_BACK = 'return redis.call("SREM", KEYS[1], ARGV[1])';

/** `slot` is what to pass to releaseCheckoutSlot when "ok" and no Checkout Session came of it. */
export type CheckoutSlot = { result: "ok" | "limit" | "error"; slot?: Slot };
type Slot = { key: string; id: string };

/** "ok" (a slot taken, or no Redis), "limit" (nothing left in the window), "error" (Redis failed). */
export async function checkoutThrottle(userId: string, store: CheckoutThrottleStore | null = checkoutThrottleStore(), nowMs: number = Date.now()): Promise<CheckoutSlot> {
  if (!store) return { result: "ok" };
  const slot = { key: keyOf(userId, nowMs), id: randomUUID() };
  try {
    // Two windows' worth of life: the key outlives its window a little, never less.
    const n = Number(await store.eval(TAKE, [slot.key], [String(2 * CHECKOUT_WINDOW_SECONDS), slot.id]));
    if (!Number.isFinite(n)) return { result: "error" };
    if (n > CHECKOUTS_PER_WINDOW) {
      // Refused tries don't use the window up: the next one is let through as soon as a slot is free.
      await releaseCheckoutSlot(slot, store);
      return { result: "limit" };
    }
    return { result: "ok", slot };
  } catch (e) {
    console.error(`[checkout] throttle unavailable: ${logErrorText(e)}`);
    // A try Redis didn't answer in time may still have been counted.
    await releaseCheckoutSlot(slot, store);
    return { result: "error" };
  }
}

/** Gives back a slot checkoutThrottle took, to the window it came from. Best effort. */
export async function releaseCheckoutSlot(slot: Slot | undefined, store: CheckoutThrottleStore | null = checkoutThrottleStore()): Promise<void> {
  if (!store || !slot) return;
  try {
    await store.eval(GIVE_BACK, [slot.key], [slot.id]);
  } catch {
    // The slot stays taken until the window is over.
  }
}
