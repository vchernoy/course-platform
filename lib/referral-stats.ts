/**
 * Referral link counters (#24) in Upstash Redis (Vercel Marketplace: KV_REST_API_URL /
 * KV_REST_API_TOKEN, or UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN). Without them nothing is
 * counted and reports show no clicks. No personal data: per course and referrer (a Clerk user id),
 * the click count, sign-ups, the referring sites' host names, and a HyperLogLog of anonymous
 * browser ids for unique visitors.
 *
 *   ap:ref:<course>            set of referrers with clicks
 *   ap:refby:<user>            set of courses this referrer has clicks or sign-ups on
 *   ap:ref:<course>:<user>     hash: clicks, signups
 *   ap:ref:<course>:<user>:v   HyperLogLog of browser ids
 *   ap:ref:<course>:<user>:s   hash: referring host -> clicks
 *   ap:ref:<course>:signed     set of hashed buyer ids already counted as a sign-up
 */
import { createHash } from "node:crypto";
import { Redis } from "@upstash/redis";
import { isSafeSlug } from "@/lib/slug";

type Env = Record<string, string | undefined>;

/** The minimum of the Redis API used here (a fake in tests). */
export type StatsStore = Pick<Redis, "sadd" | "smembers" | "hincrby" | "hgetall" | "pfadd" | "pfcount">;

let cached: { key: string; store: StatsStore } | null = null;

export function statsStore(env: Env = process.env): StatsStore | null {
  const url = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  if (!url || !token) return null;
  if (cached?.key !== url) cached = { key: url, store: new Redis({ url, token }) };
  return cached.store;
}

/** Runs `fn` holding a lock on one key across server instances, or returns "busy". */
export type PaymentLock = <T>(key: string, fn: () => Promise<T>) => Promise<T | "busy">;

let lockRedis: { key: string; redis: Redis } | null = null;

/**
 * A lock per Stripe payment for paying rewards (Redis SET NX with a 2-minute expiry), or null without
 * Redis: then nothing can stop two payouts from running at once, so cashbacks are refused
 * (lib/referral-payouts.ts) and only "paid by hand" (write-once) is possible.
 */
export function paymentLock(env: Env = process.env): PaymentLock | null {
  const url = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  if (!url || !token) return null;
  if (lockRedis?.key !== url) lockRedis = { key: url, redis: new Redis({ url, token }) };
  const redis = lockRedis.redis;
  return async (key, fn) => {
    const k = `ap:lock:pay:${key}`;
    const owner = crypto.randomUUID();
    if ((await redis.set(k, owner, { nx: true, ex: 120 })) !== "OK") return "busy";
    try {
      return await fn();
    } finally {
      // Only our own lock (it may have expired and been taken).
      await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", [k], [owner]).catch(() => undefined);
    }
  };
}

const MAX_SOURCES = 50;
const k = (offering: string, referrer: string) => `ap:ref:${offering}:${referrer}`;

export async function recordClick(store: StatsStore, offering: string, referrer: string, visitorId: string | null, source: string): Promise<void> {
  const key = k(offering, referrer);
  const sources = await store.hgetall<Record<string, number>>(`${key}:s`);
  // Keep the sources list short: past 50 hosts, new ones go under "other".
  const host = !sources || Object.hasOwn(sources, source) || Object.keys(sources).length < MAX_SOURCES ? source : "other";
  await Promise.all([
    store.sadd(`ap:ref:${offering}`, referrer),
    store.sadd(`ap:refby:${referrer}`, offering),
    store.hincrby(key, "clicks", 1),
    store.hincrby(`${key}:s`, host, 1),
    ...(visitorId ? [store.pfadd(`${key}:v`, visitorId)] : []),
  ]);
}

/** A sign-up from a link: counted once per account and course, even if two syncs race. */
export async function recordSignup(store: StatsStore, offering: string, referrer: string, buyerUserId: string): Promise<boolean> {
  const buyer = createHash("sha256").update(`ap-signup:${buyerUserId}`).digest("base64url").slice(0, 22);
  if ((await store.sadd(`ap:ref:${offering}:signed`, buyer)) !== 1) return false;
  await Promise.all([
    store.sadd(`ap:ref:${offering}`, referrer),
    store.sadd(`ap:refby:${referrer}`, offering),
    store.hincrby(k(offering, referrer), "signups", 1),
  ]);
  return true;
}

export type LinkStats = { clicks: number; unique: number; signups: number; sources: Record<string, number> };
export const NO_STATS: LinkStats = { clicks: 0, unique: 0, signups: 0, sources: {} };

export async function readStats(store: StatsStore, offering: string, referrer: string): Promise<LinkStats> {
  const key = k(offering, referrer);
  const [h, unique, sources] = await Promise.all([
    store.hgetall<Record<string, number | string>>(key),
    store.pfcount(`${key}:v`),
    store.hgetall<Record<string, number | string>>(`${key}:s`),
  ]);
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const src: Record<string, number> = {};
  for (const [host, n] of Object.entries(sources ?? {})) src[host] = num(n);
  return { clicks: num(h?.clicks), unique: num(unique), signups: num(h?.signups), sources: src };
}

/** Referrers with clicks on this course. */
export async function referrersWithClicks(store: StatsStore, offering: string): Promise<string[]> {
  return ((await store.smembers(`ap:ref:${offering}`)) ?? []).filter((x) => /^user_[A-Za-z0-9]{10,64}$/.test(x));
}

/** Courses this referrer has any clicks or sign-ups on (kept after enrollment closes). */
export async function coursesWithClicks(store: StatsStore, referrer: string): Promise<string[]> {
  return ((await store.smembers(`ap:refby:${referrer}`)) ?? []).filter(isSafeSlug);
}

/** Top sources, most clicks first. */
export function topSources(sources: Record<string, number>, n = 3): [string, number][] {
  return Object.entries(sources)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n);
}
