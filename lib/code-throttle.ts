/**
 * A limit on discount codes that don't work, per signed-in user (codes are only checked for a
 * signed-in buyer: the sales page and checkout). Codes can be short, so without a limit a script
 * could try many and find one. Past FAILED_CODES_PER_HOUR failed codes in an hour, codes aren't
 * checked for that user until the hour is over. Upstash Redis (lib/redis-env.ts); without Redis, or
 * when it fails, codes are checked as before.
 */
import type { Redis } from "@upstash/redis";
import { redisFromEnv } from "@/lib/redis-env";

export const FAILED_CODES_PER_HOUR = 20;
const WINDOW_SECONDS = 3600;

/** The minimum of the Redis API used here (a fake in tests). */
export type CodeThrottleStore = Pick<Redis, "get" | "incrby" | "expire">;

export function codeThrottleStore(): CodeThrottleStore | null {
  return redisFromEnv();
}

const keyOf = (userId: string) => `ap:codefail:${userId}`;

/** Whether this user tried too many codes that didn't work in the last hour. */
export async function codeTriesBlocked(userId: string, store: CodeThrottleStore | null = codeThrottleStore()): Promise<boolean> {
  if (!store) return false;
  try {
    return Number((await store.get<number | string>(keyOf(userId))) ?? 0) >= FAILED_CODES_PER_HOUR;
  } catch {
    return false;
  }
}

/** Counts `failed` codes that didn't work for this user. Best effort. */
export async function noteFailedCodes(userId: string, failed: number, store: CodeThrottleStore | null = codeThrottleStore()): Promise<void> {
  if (!store || failed <= 0) return;
  try {
    const k = keyOf(userId);
    await store.incrby(k, failed);
    // The window starts with the first failure (NX: only when the key has no expiry yet, so a lost
    // EXPIRE is set on the next failure and the key never stays forever).
    await store.expire(k, WINDOW_SECONDS, "NX");
  } catch {
    // Codes stay checked as before.
  }
}
