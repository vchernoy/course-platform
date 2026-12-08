/**
 * Throttle for Help-page questions (#103), checked before any GitHub call: in a GitHub enrollments
 * source every question costs calls of the token that also records paid enrollments, so a script
 * posting the form must not be able to spend that token's hourly quota.
 *
 * - With Upstash Redis (same env as lib/referral-stats.ts): an atomic counter per offering, person
 *   and UTC day (INCR + EXPIRE), kept equal to questions recorded + in flight: a refused try is
 *   taken back at once, a failed one by releaseQuestionThrottle. Past DAILY_LIMIT: refused, on
 *   every server, without GitHub.
 * - Always: an in-process note of "limit reached" per offering, person and day, set only when the
 *   writer found all of today's ids taken (the files), so repeats on the same server cost nothing,
 *   also without Redis.
 *
 * The real limit stays the write-once question files (lib/enrollment-writer.ts writeQuestion); this
 * only stops early. A Redis error lets the question through, as without Redis. No email in any key:
 * a hash of it.
 */
import { createHash } from "node:crypto";
import { Redis } from "@upstash/redis";
import { DAILY_LIMIT } from "@/lib/questions";
import { normalizeEmail } from "@/lib/students";

type Env = Record<string, string | undefined>;

/** The minimum of the Redis API used here (a fake in tests). */
export type ThrottleStore = Pick<Redis, "incr" | "decr" | "expire">;

let cached: { key: string; store: ThrottleStore } | null = null;

export function throttleStore(env: Env = process.env): ThrottleStore | null {
  const url = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  if (!url || !token) return null;
  if (cached?.key !== url) cached = { key: url, store: new Redis({ url, token }) };
  return cached.store;
}

const MAX_NOTES = 10_000;
const limitReached = new Set<string>();

/** Per offering, person and UTC day, like the question ids and paths (lib/questions.ts). */
function throttleKey(offering: string, email: string, atIso: string): string {
  return `${offering}:${createHash("sha256").update(normalizeEmail(email)).digest("hex").slice(0, 32)}:${atIso.slice(0, 10)}`;
}

/** Remembers on this server that the person has no questions left today in this offering. */
export function noteQuestionLimit(offering: string, email: string, atIso: string): void {
  if (limitReached.size >= MAX_NOTES) limitReached.clear(); // only a cache: forgetting is safe
  limitReached.add(throttleKey(offering, email, atIso));
}

/** For tests. */
export function clearQuestionLimitNotes(): void {
  limitReached.clear();
}

/** "limit" when the person may not ask again today (decided without GitHub); "ok" to go on. */
export async function questionThrottle(offering: string, email: string, atIso: string, store: ThrottleStore | null = throttleStore()): Promise<"ok" | "limit"> {
  return (await questionThrottleState(offering, email, atIso, store)) === "limit" ? "limit" : "ok";
}

/**
 * Like questionThrottle, but says when Redis couldn't count ("unavailable": no Redis, or it failed;
 * nothing was taken), so a caller with no other bound (student replies) can apply its own cap.
 */
export async function questionThrottleState(
  offering: string,
  email: string,
  atIso: string,
  store: ThrottleStore | null = throttleStore(),
): Promise<"ok" | "limit" | "unavailable"> {
  const key = throttleKey(offering, email, atIso);
  if (limitReached.has(key)) return "limit";
  if (!store) return "unavailable";
  let count: number;
  try {
    const k = `ap:q:${key}`;
    count = await store.incr(k);
    // Every time, not only after the first INCR: a lost EXPIRE must not keep the key forever.
    await store.expire(k, 2 * 24 * 3600);
  } catch (e) {
    console.error(`[help] question throttle unavailable: ${e instanceof Error ? e.message : "error"}`);
    return "unavailable";
  }
  if (count > DAILY_LIMIT) {
    // A refused try holds no slot: the counter stays recorded + in flight, so if an in-flight
    // question fails and is released, the person can still ask it. No in-process note either: only
    // the writer's "limit" (the files) sets that.
    await store.decr(`ap:q:${key}`).catch(() => undefined);
    return "limit";
  }
  return "ok";
}

/**
 * Gives back the try counted by questionThrottle when the question could not be recorded (GitHub
 * error, timeout), so an outage doesn't use up the person's day. Best effort: never below 0, errors
 * ignored. Leaves the in-process note alone (only the writer's "limit" sets it).
 */
export async function releaseQuestionThrottle(offering: string, email: string, atIso: string, store: ThrottleStore | null = throttleStore()): Promise<void> {
  if (!store) return;
  const k = `ap:q:${throttleKey(offering, email, atIso)}`;
  try {
    // A DECR on a key that expired meanwhile would go negative: undo it.
    if ((await store.decr(k)) < 0) await store.incr(k);
  } catch (e) {
    console.error(`[help] question throttle not released: ${e instanceof Error ? e.message : "error"}`);
  }
}
