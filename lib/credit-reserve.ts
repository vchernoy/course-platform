/**
 * Holding a credit for one checkout (lib/credits.ts), in Upstash Redis (the KV_* / UPSTASH_* env
 * of lib/referral-stats.ts). A credit used towards a paid checkout only shows as used once that
 * payment's record is deployed; until then this hold keeps the same credit off other checkouts:
 * SET NX for a day, owned by one user and course (that same checkout may be retried). Without Redis,
 * a credit is only used when it covers the whole price (that path is write-once on its own).
 */
import { Redis } from "@upstash/redis";

export type CreditReserver = (creditId: string, holder: string) => Promise<boolean>;

const HOLD_SECONDS = 24 * 3600;
let cached: { key: string; redis: Redis } | null = null;

export function creditReserver(env: Record<string, string | undefined> = process.env): CreditReserver | null {
  const url = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  if (!url || !token) return null;
  if (cached?.key !== url) cached = { key: url, redis: new Redis({ url, token }) };
  const redis = cached.redis;
  return async (creditId, holder) => {
    const key = `ap:credit:${creditId}`;
    if ((await redis.set(key, holder, { nx: true, ex: HOLD_SECONDS })) === "OK") return true;
    return (await redis.get<string>(key)) === holder;
  };
}
