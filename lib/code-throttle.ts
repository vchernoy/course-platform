/**
 * A limit on discount codes that don't work, per signed-in user (codes are only checked for a
 * signed-in buyer: the sales page and checkout). Codes can be short, so without a limit a script
 * could try many and find one.
 *
 * The distinct codes a user tries are kept in a set for an hour from the first try. A request adds
 * its codes before they are checked, atomically, and goes on only while the set has at most
 * DISTINCT_CODES_PER_HOUR codes: parallel requests can't all slip under the limit, and trying the
 * same code again (a reload, an old link) doesn't count again. Codes that worked are taken back out,
 * so only codes that didn't work use the allowance. Upstash Redis (lib/redis-env.ts); without
 * Redis configured, codes are checked as before; when Redis is configured but fails, codes are not
 * checked (the limit can't be counted), the same as when the limit is reached.
 */
import type { Redis } from "@upstash/redis";
import { redisFromEnv } from "@/lib/redis-env";

export const DISTINCT_CODES_PER_HOUR = 20;
const WINDOW_SECONDS = 3600;

/** The minimum of the Redis API used here (a fake in tests). */
export type CodeThrottleStore = Pick<Redis, "eval" | "srem">;

export function codeThrottleStore(): CodeThrottleStore | null {
  return redisFromEnv();
}

const keyOf = (userId: string) => `ap:codetries:${userId}`;

// Adds the codes, starts the hour if it hasn't started (a key without expiry gets one), returns the count.
const ADD = 'redis.call("SADD", KEYS[1], unpack(ARGV, 2)) if redis.call("TTL", KEYS[1]) < 0 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end return redis.call("SCARD", KEYS[1])';

/**
 * Records that this user is trying these codes, and whether they may be checked: false once the
 * user has tried more than the hourly number of distinct codes.
 */
export async function mayTryCodes(userId: string, codes: readonly string[], store: CodeThrottleStore | null = codeThrottleStore()): Promise<boolean> {
  if (!store || !codes.length) return true;
  try {
    const n = Number(await store.eval(ADD, [keyOf(userId)], [String(WINDOW_SECONDS), ...codes.map((c) => c.toUpperCase())]));
    return !(n > DISTINCT_CODES_PER_HOUR);
  } catch {
    return false;
  }
}

/** Takes codes that worked back out of the user's tries. Best effort. */
export async function codesWorked(userId: string, codes: readonly string[], store: CodeThrottleStore | null = codeThrottleStore()): Promise<void> {
  if (!store || !codes.length) return;
  try {
    await store.srem(keyOf(userId), ...codes.map((c) => c.toUpperCase()));
  } catch {
    // They stay counted until the hour is over.
  }
}
