/**
 * What the admin remembers about recordings uploaded from it (lib/recording-upload.ts), in the
 * platform's Upstash Redis (lib/redis-env.ts):
 *
 * - `ap:recupload:day:<sha256 of the owner's email>:<YYYY-MM-DD>`: how many videos the owner created
 *   that UTC day. An upload costs storage and encoding, so without this count none is started.
 * - `ap:recupload:list:<offering>`: a hash, video id → what it was started for. It shows encoding
 *   status and uploads that never finished, on any device. Nothing depends on it for finishing.
 */
import { createHash } from "node:crypto";
import type { Redis } from "@upstash/redis";
import { isValidBunnyLibraryId, isValidBunnyVideoId } from "@/lib/bunny-stream";
import { redisFromEnv } from "@/lib/redis-env";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";

export const NEW_VIDEOS_PER_DAY = 20;

export type RecordingRecord = { videoId: string; libraryId: string; slot: string; title: string; /** ISO */ createdAt: string; /** ISO, when it was added to videos.yaml */ publishedAt?: string };

/** The minimum of the Redis API used here (a fake in tests). */
export type RecordingRedis = Pick<Redis, "eval" | "decr" | "hset" | "hgetall" | "hdel">;

export function recordingRedis(): RecordingRedis | null {
  return redisFromEnv();
}

const dayKey = (email: string, nowMs: number) =>
  `ap:recupload:day:${createHash("sha256").update(normalizeEmail(email)).digest("hex")}:${new Date(nowMs).toISOString().slice(0, 10)}`;
const listKey = (offering: string) => `ap:recupload:list:${offering}`;

const COUNT = 'local n = redis.call("INCR", KEYS[1]) redis.call("EXPIRE", KEYS[1], ARGV[1]) return n';

/** Counts one more new video for this owner today; false when the day's number is used up. Throws when Redis fails. */
export async function takeDailyUpload(redis: RecordingRedis, email: string, nowMs: number): Promise<boolean> {
  const n = Number(await redis.eval(COUNT, [dayKey(email, nowMs)], [String(2 * 24 * 60 * 60)]));
  return n > 0 && n <= NEW_VIDEOS_PER_DAY;
}

/** For certain, no video came of it. Best effort. */
export async function giveBackDailyUpload(redis: RecordingRedis, email: string, nowMs: number): Promise<void> {
  await redis.decr(dayKey(email, nowMs)).catch(() => {});
}

export async function saveRecording(redis: RecordingRedis, offering: string, r: RecordingRecord): Promise<void> {
  await redis.hset(listKey(offering), { [r.videoId]: r });
}

export async function forgetRecordings(redis: RecordingRedis, offering: string, videoIds: readonly string[]): Promise<void> {
  if (videoIds.length) await redis.hdel(listKey(offering), ...videoIds);
}

/** Newest first. */
export async function listRecordings(redis: RecordingRedis, offering: string): Promise<RecordingRecord[]> {
  const all = (await redis.hgetall<Record<string, unknown>>(listKey(offering))) ?? {};
  const out: RecordingRecord[] = [];
  for (const [videoId, v] of Object.entries(all)) {
    const r = v as Partial<RecordingRecord> | null;
    if (!r || typeof r !== "object" || !isValidBunnyVideoId(videoId)) continue;
    if (typeof r.libraryId !== "string" || !isValidBunnyLibraryId(r.libraryId) || typeof r.slot !== "string" || !isSafeSlug(r.slot)) continue;
    if (typeof r.createdAt !== "string" || Number.isNaN(Date.parse(r.createdAt))) continue;
    out.push({
      videoId,
      libraryId: r.libraryId,
      slot: r.slot,
      title: typeof r.title === "string" ? r.title : r.slot,
      createdAt: r.createdAt,
      ...(typeof r.publishedAt === "string" && !Number.isNaN(Date.parse(r.publishedAt)) ? { publishedAt: r.publishedAt } : {}),
    });
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
