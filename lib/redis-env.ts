/**
 * The platform's Upstash Redis (Vercel Marketplace: KV_REST_API_URL / KV_REST_API_TOKEN, or
 * UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN). Null when neither pair is set (local
 * development, tests): every caller then keeps working without Redis. One client per URL and mode.
 *
 * Outside Production: a Vercel deployment whose `VERCEL_ENV` isn't `production` (Preview, Development)
 * gets no Redis unless `REDIS_NON_PRODUCTION_HOST` names the host of the Redis it was given. That
 * statement says "this is a separate, non-production database": a Preview that inherited the
 * Production variables (the Marketplace connects every environment by default) can then never read or
 * change real students' state. Outside Vercel (local, tests, scripts) nothing changes. Every Redis
 * client of the platform takes its credentials from redisCredentials(), so this one check covers all.
 *
 * `raw: true` turns off the client's automatic JSON parsing of replies, so a stored string comes
 * back exactly as written (needed for compare-and-set on JSON values, lib/user-state.ts).
 * `quick: true` gives the client QUICK_REDIS, for calls a buyer waits for.
 */
import { Redis } from "@upstash/redis";

type Env = Record<string, string | undefined>;

const clients = new Map<string, Redis>();

/** The most one call of a client made with QUICK_REDIS may take, retry included. */
export const QUICK_REDIS_MS = 1500;
/**
 * Client options for a call a buyer waits for: one quick retry and a time limit, after which the call
 * throws (the default retries for about 4 s and waits for a silent server without end).
 */
export const QUICK_REDIS = { retry: { retries: 1, backoff: () => 100 }, signal: () => AbortSignal.timeout(QUICK_REDIS_MS) };

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

let warned = false;

/**
 * Why this deployment may not use the Redis in its variables, or null when it may: outside Vercel
 * and in Production always; in Preview and Development only with `REDIS_NON_PRODUCTION_HOST` set
 * to that Redis's host.
 */
export function redisRefusal(env: Env, url: string): string | null {
  const vercelEnv = env.VERCEL_ENV?.trim();
  if (!vercelEnv || vercelEnv === "production") return null;
  const host = hostOf(url);
  const declared = env.REDIS_NON_PRODUCTION_HOST?.trim().toLowerCase();
  if (host && declared === host) return null;
  return declared
    ? `REDIS_NON_PRODUCTION_HOST doesn't match the Redis host; Redis is off in ${vercelEnv}`
    : `Redis is off in ${vercelEnv}: set REDIS_NON_PRODUCTION_HOST to a separate database's host to use one`;
}

/** The Redis URL and token this deployment may use, or null (none set, or refused outside Production). */
export function redisCredentials(env: Env = process.env): { url: string; token: string } | null {
  const url = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  if (!url || !token) return null;
  const refusal = redisRefusal(env, url);
  if (refusal) {
    if (!warned) console.warn(`[redis] ${refusal}`);
    warned = true;
    return null;
  }
  return { url, token };
}

export function redisConfigured(env: Env = process.env): boolean {
  return redisCredentials(env) !== null;
}

export function redisFromEnv(env: Env = process.env, opts: { raw?: boolean; quick?: boolean } = {}): Redis | null {
  const creds = redisCredentials(env);
  if (!creds) return null;
  const { url, token } = creds;
  const key = `${opts.raw ? "raw" : "json"}${opts.quick ? " quick" : ""} ${url}`;
  let client = clients.get(key);
  if (!client) {
    if (clients.size > 8) clients.clear(); // tests with many fake URLs
    client = new Redis({ url, token, ...(opts.raw ? { automaticDeserialization: false } : {}), ...(opts.quick ? QUICK_REDIS : {}) });
    clients.set(key, client);
  }
  return client;
}
