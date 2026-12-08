/**
 * The instant copy of Help questions, contact messages, their status changes and replies, in Upstash
 * Redis (same env as lib/question-throttle.ts). The durable copy is the users source (GitHub), which
 * the site reads only from the next deploy (~15 minutes); this copy makes a new item show at once.
 * Pages show the two merged, without repeats (lib/threads.ts).
 *
 * Only ever written after the users source took the item, so Redis never holds anything the source
 * lacks. Without Redis, or on a Redis error, nothing is lost: items show after the next deploy.
 *
 *   ap:help:q:<offering>      list of questions (JSON)
 *   ap:help:st:<offering>     list of question status changes
 *   ap:help:r:<offering>      list of replies on the offering's questions
 *   ap:contact:m:<site>       list of contact messages
 *   ap:contact:st:<site>      list of contact status changes
 *   ap:contact:r:<site>       list of replies on the site's contact messages
 *
 * Keys hold slugs only, never an email (the values are the same records as the files, emails included). Each list keeps its newest LIVE_CAP items and expires
 * LIVE_TTL_SECONDS after the last write; older items are ignored on read too (the deploy has long
 * picked them up).
 */
import { Redis } from "@upstash/redis";
import { isSafeSlug } from "@/lib/slug";

type Env = Record<string, string | undefined>;

/** The minimum of the Redis API used here (a fake in tests). */
export type LiveStore = Pick<Redis, "rpush" | "ltrim" | "expire" | "lrange">;

export const LIVE_TTL_SECONDS = 45 * 24 * 3600;
export const LIVE_CAP = 500;

let cached: { key: string; store: LiveStore } | null = null;

export function liveStore(env: Env = process.env): LiveStore | null {
  const url = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  if (!url || !token) return null;
  if (cached?.key !== url) cached = { key: url, store: new Redis({ url, token }) };
  return cached.store;
}

export type LiveList = "help:q" | "help:st" | "help:r" | "contact:m" | "contact:st" | "contact:r";

export function liveKey(list: LiveList, scope: string): string {
  if (!isSafeSlug(scope)) throw new Error("bad scope");
  return `ap:${list}:${scope}`;
}

/** Appends one item. Best effort: false (logged without data) when Redis is missing or fails. */
export async function pushLive(list: LiveList, scope: string, item: unknown, store: LiveStore | null = liveStore()): Promise<boolean> {
  if (!store) return false;
  const key = liveKey(list, scope);
  try {
    await store.rpush(key, JSON.stringify(item));
    await store.ltrim(key, -LIVE_CAP, -1);
    await store.expire(key, LIVE_TTL_SECONDS);
    return true;
  } catch (e) {
    console.error(`[live] ${list} ${scope}: not stored: ${e instanceof Error ? e.message : "error"}`);
    return false;
  }
}

/**
 * The list's items that pass `validate` and are newer than the TTL; [] without Redis or on an error.
 * Upstash returns JSON strings already parsed; both forms are accepted.
 */
export async function readLive<T extends { at: string }>(
  list: LiveList,
  scope: string,
  validate: (raw: unknown) => T,
  store: LiveStore | null = liveStore(),
  nowMs: number = Date.now()
): Promise<T[]> {
  if (!store || !isSafeSlug(scope)) return [];
  let raw: unknown[];
  try {
    raw = await store.lrange<unknown>(liveKey(list, scope), 0, -1);
  } catch (e) {
    console.error(`[live] ${list} ${scope}: not read: ${e instanceof Error ? e.message : "error"}`);
    return [];
  }
  const out: T[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    try {
      const item = validate(typeof r === "string" ? JSON.parse(r) : r);
      if (nowMs - Date.parse(item.at) <= LIVE_TTL_SECONDS * 1000) out.push(item);
    } catch {
      // A bad entry is skipped (no data in the log).
    }
  }
  return out;
}
