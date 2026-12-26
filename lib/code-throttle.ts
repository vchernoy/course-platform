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
 * checked (the limit can't be counted), and the buyer is told so, not that they reached the limit.
 *
 * Besides that, the codes that didn't work are counted per course and clock hour over all users, and
 * the owner hears when an hour has many of them, at most once an hour over all courses
 * (noteWrongCodes); other courses that get there in that hour are in the server log. That count
 * blocks nobody.
 */
import { randomUUID } from "node:crypto";
import type { Redis } from "@upstash/redis";
import { sendAlert } from "@/lib/alerts";
import { logErrorText } from "@/lib/log-error";
import { redisFromEnv } from "@/lib/redis-env";

export const DISTINCT_CODES_PER_HOUR = 20;
const WINDOW_SECONDS = 3600;

/** The minimum of the Redis API used here (a fake in tests). */
export type CodeThrottleStore = Pick<Redis, "eval" | "srem">;

export function codeThrottleStore(): CodeThrottleStore | null {
  return redisFromEnv(process.env, { quick: true });
}

const keyOf = (userId: string) => `ap:codetries:${userId}`;

// Adds the codes, starts the hour if it hasn't started (a key without expiry gets one), returns the count.
const ADD = 'redis.call("SADD", KEYS[1], unpack(ARGV, 2)) if redis.call("TTL", KEYS[1]) < 0 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end return redis.call("SCARD", KEYS[1])';

/**
 * Records that this user is trying these codes, and whether they may be checked: false once the
 * user has tried more than the hourly number of distinct codes, null when Redis can't tell.
 */
export async function mayTryCodes(userId: string, codes: readonly string[], store: CodeThrottleStore | null = codeThrottleStore()): Promise<boolean | null> {
  if (!store || !codes.length) return true;
  try {
    const n = Number(await store.eval(ADD, [keyOf(userId)], [String(WINDOW_SECONDS), ...codes.map((c) => c.toUpperCase())]));
    return !(n > DISTINCT_CODES_PER_HOUR);
  } catch (e) {
    console.error(`[discounts] codes not checked: ${logErrorText(e)}`);
    return null;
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

/** From this many different tries that didn't work in one hour, for one course, the owner is alerted (once an hour in all). */
export const WRONG_CODES_ALERT = 100;

// Adds the tries (none once the number was reached, so the set stays small). 1 for the one call an
// hour, over all courses, that is to alert: the number is reached and KEYS[2] wasn't set yet. 2 when
// this call reached it but another course's alert went out: once an hour per course, as later calls get 0.
// ARGV[3] names the call: asking again after no answer gets 1 again if the first try claimed the alert.
const NOTE =
  'if redis.call("GET", KEYS[2]) == ARGV[3] then return 1 end if redis.call("SCARD", KEYS[1]) >= tonumber(ARGV[1]) then return 0 end redis.call("SADD", KEYS[1], unpack(ARGV, 4)) redis.call("EXPIRE", KEYS[1], ARGV[2]) if redis.call("SCARD", KEYS[1]) < tonumber(ARGV[1]) then return 0 end if redis.call("SET", KEYS[2], ARGV[3], "NX", "EX", ARGV[2]) then return 1 end return 2';

/**
 * Counts codes that didn't work for this course (the same code by the same user once an hour), and
 * alerts the owner when an hour reaches WRONG_CODES_ALERT, for the first such course only: the same
 * codes are often tried on several courses. The others are logged. Best effort: never throws, and
 * changes nothing for the buyer.
 */
export async function noteWrongCodes(
  offeringSlug: string,
  userId: string,
  codes: readonly string[],
  opts: { store?: Pick<Redis, "eval"> | null; now?: number; alert?: typeof sendAlert } = {}
): Promise<void> {
  const store = opts.store === undefined ? codeThrottleStore() : opts.store;
  if (!store || !codes.length) return;
  const hour = new Date(opts.now ?? Date.now()).toISOString().slice(0, 13);
  try {
    const tries = codes.map((c) => `${userId}|${c.toUpperCase()}`);
    const call = randomUUID();
    const note = () => store.eval(NOTE, [`ap:codewrong:${offeringSlug}:${hour}`, `ap:codewrong-alerted:${hour}`], [String(WRONG_CODES_ALERT), String(2 * WINDOW_SECONDS), call, ...tries]);
    // Once more after a failure: an answer lost on the way must not lose the hour's alert.
    const reached = Number(await note().catch(note));
    // The course and the hour only, never the codes or who tried them.
    if (reached === 2) console.warn(`[discounts] ${offeringSlug}: ${WRONG_CODES_ALERT} or more codes that don't work since ${hour.slice(11)}:00 UTC; not alerted, as another course's alert went out this hour`);
    if (reached !== 1) return;
    await (opts.alert ?? sendAlert)({
      title: "Many discount codes that don't work",
      details: {
        Offering: offeringSlug,
        "How many": `${WRONG_CODES_ALERT} or more since ${hour.slice(11)}:00 UTC`,
        "What it means": "Perhaps an old or misspelled code is being shared. Nobody was blocked and no discount changed. The course's codes are in Admin → Enrollments. If other courses reach this number in the same hour, there is no further alert; the server log names them.",
      },
    });
  } catch (e) {
    console.error(`[discounts] ${offeringSlug}: codes that didn't work not counted: ${logErrorText(e)}`);
  }
}
