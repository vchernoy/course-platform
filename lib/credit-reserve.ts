/**
 * Holding a credit for one checkout (lib/credits.ts), in Upstash Redis (the KV_* / UPSTASH_* env
 * of lib/referral-stats.ts). A credit used towards a paid checkout only shows as used once that
 * payment's record is deployed; until then this hold keeps the same credit off other checkouts:
 * SET NX for a day, owned by one user and course (that same checkout may be retried, which renews it). Without Redis,
 * a credit is only used when it covers the whole price (that path is write-once on its own).
 *
 * A checkout that fails ends its hold, but only when no other try of the same checkout has renewed it:
 * an earlier try may have a Stripe page open, with this credit already off its price.
 *
 * Every call has a time limit (QUICK_REDIS), and running out of it never frees a credit:
 * - Reserving throws, so checkout stops before Stripe. If the hold was made all the same, it is this
 *   buyer's own: pressing "Pay" again renews it, and it ends within a day.
 * - Releasing gives up, and the hold ends within a day.
 * - The course page's look-up throws; the page then shows the credit, and checkout decides.
 */
import { Redis } from "@upstash/redis";
import { QUICK_REDIS, redisCredentials } from "@/lib/redis-env";

export type CreditReserver = (creditId: string, holder: string) => Promise<boolean>;
/** Whether another checkout (another user or course) holds this credit now; reads only. */
export type CreditPeek = (creditId: string, holder: string) => Promise<boolean>;

const HOLD_SECONDS = 24 * 3600;
let cached: { key: string; redis: Redis } | null = null;

function redisFrom(env: Record<string, string | undefined>): Redis | null {
  const creds = redisCredentials(env);
  if (!creds) return null;
  const { url, token } = creds;
  if (cached?.key !== url) cached = { key: url, redis: new Redis({ url, token, ...QUICK_REDIS }) };
  return cached.redis;
}

const holdKey = (creditId: string) => `ap:credit:${creditId}`;
/** Set, for as long as the hold, once a second try of the same checkout has used the hold. */
const renewedKey = (creditId: string) => `ap:credit:${creditId}:renewed`;

const RENEW =
  'if redis.call("GET", KEYS[1]) == ARGV[1] then redis.call("EXPIRE", KEYS[1], ARGV[2]) redis.call("SET", KEYS[2], "1", "EX", ARGV[2]) return 1 end return 0';
const RELEASE = 'if redis.call("GET", KEYS[1]) == ARGV[1] and redis.call("EXISTS", KEYS[2]) == 0 then return redis.call("DEL", KEYS[1]) end return 0';

export function creditReserver(env: Record<string, string | undefined> = process.env): CreditReserver | null {
  const redis = redisFrom(env);
  if (!redis) return null;
  return async (creditId, holder) => {
    if ((await redis.set(holdKey(creditId), holder, { nx: true, ex: HOLD_SECONDS })) === "OK") return true;
    // The same checkout again (a retry): the hold starts over, so a retry late in the day still has a
    // full day for its payment's record to be deployed. Atomic, so another holder's hold is never touched.
    const renewed = await redis.eval(RENEW, [holdKey(creditId), renewedKey(creditId)], [holder, String(HOLD_SECONDS)]);
    return renewed === 1;
  };
}

export function creditPeek(env: Record<string, string | undefined> = process.env): CreditPeek | null {
  const redis = redisFrom(env);
  if (!redis) return null;
  return async (creditId, holder) => {
    const held = await redis.get<string>(holdKey(creditId));
    return held !== null && held !== undefined && held !== holder;
  };
}

/**
 * Ends the hold a failed checkout made, so other checkouts can use the credit. A hold that this
 * holder's other tries share stays (see above). Best effort.
 */
export async function releaseCredit(creditId: string, holder: string, env: Record<string, string | undefined> = process.env): Promise<void> {
  const redis = redisFrom(env);
  if (!redis) return;
  try {
    await redis.eval(RELEASE, [holdKey(creditId), renewedKey(creditId)], [holder]);
  } catch {
    // The hold ends on its own after a day.
  }
}

/** How many credits to try before giving up (a buyer rarely has more than one or two). */
const MAX_CREDIT_TRIES = 5;

/**
 * The quote with a credit this checkout can have: when the best credit is held by another of the
 * buyer's checkouts (another course), the next best one, and so on. `take` says whether this
 * checkout can have the credit: it reserves it (checkout) or only checks (the course page).
 * `heldElsewhere`: the buyer has a credit for this course, but every one is held by another checkout.
 */
export async function quoteWithFreeCredit<Q extends { applied: readonly { id: string }[] }>(
  quoteFor: (excluded: ReadonlySet<string>) => Q | null,
  isCredit: (id: string) => boolean,
  take: (creditId: string) => Promise<boolean>
): Promise<{ quote: Q | null; heldElsewhere: boolean }> {
  const excluded = new Set<string>();
  let q = quoteFor(excluded);
  for (let i = 0; i < MAX_CREDIT_TRIES; i++) {
    const id = q?.applied.map((a) => a.id).find(isCredit);
    if (!id) return { quote: q, heldElsewhere: excluded.size > 0 };
    if (await take(id)) return { quote: q, heldElsewhere: false };
    excluded.add(id);
    q = quoteFor(excluded);
  }
  return { quote: q, heldElsewhere: true };
}
