/**
 * The platform's Upstash Redis (Vercel Marketplace: KV_REST_API_URL / KV_REST_API_TOKEN, or
 * UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN). Null when neither pair is set (local
 * development, tests): every caller then keeps working without Redis. One client per URL and mode.
 *
 * `raw: true` turns off the client's automatic JSON parsing of replies, so a stored string comes
 * back exactly as written (needed for compare-and-set on JSON values, lib/user-state.ts).
 */
import { Redis } from "@upstash/redis";

type Env = Record<string, string | undefined>;

const clients = new Map<string, Redis>();

export function redisConfigured(env: Env = process.env): boolean {
  return Boolean((env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL)?.trim() && (env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN)?.trim());
}

export function redisFromEnv(env: Env = process.env, opts: { raw?: boolean } = {}): Redis | null {
  const url = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  if (!url || !token) return null;
  const key = `${opts.raw ? "raw" : "json"} ${url}`;
  let client = clients.get(key);
  if (!client) {
    if (clients.size > 8) clients.clear(); // tests with many fake URLs
    client = new Redis({ url, token, ...(opts.raw ? { automaticDeserialization: false } : {}) });
    clients.set(key, client);
  }
  return client;
}
