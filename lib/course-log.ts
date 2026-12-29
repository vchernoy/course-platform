/**
 * The dated record of how a person used a course (#395): lesson pages opened and marked done,
 * self-tests taken, minutes of recordings played, and the Zoom link opened. Not every click, and no
 * IP address or device. It lets an owner show that a buyer used the course, for example when a
 * payment is disputed. What is logged for whom: lib/course-log-visit.ts. docs/course-log.md.
 *
 * Only in Upstash Redis. Without Redis there is no log: Clerk's metadata is far too small for it.
 *
 *   ap:log:<course>:<sha256 of the email>   one hash per person and course
 *     <day>|<kind>|<item>   "<first>,<last>,<number>[,<score>,<total>]"
 *     email, course, last (time of the last entry), credited (see below), dropped,
 *     ended (since when the daily job has found no access; absent while there is access),
 *     held (when the log was to be deleted before the job kept it longer, lib/course-log-expiry.ts)
 *   ap:logs                                 the set of those keys (the daily job)
 *
 * - One entry per day (UTC) and item, so opening a page ten times a day is one entry with the first
 *   and the last time and the number 10. Times are Unix seconds. For a recording the number is
 *   seconds played, for a self-test the times it was checked, with the last score.
 * - Every write is one Lua script: one round trip, and atomic, so two tabs never lose an entry.
 * - A recording's minutes come from the browser, so they can't add up faster than real time: a report
 *   counts at most the time since the time already counted for this person in this course (all tabs
 *   and recordings together), and at most MAX_REPORT_SECONDS at once (`credited`).
 * - Bounded: at most MAX_ENTRIES per person and course; past it the entries of the oldest days go
 *   first (`dropped` counts them).
 * - Deleted by Redis itself: every write keeps the key for at least a year from then, and the daily
 *   job sets the exact day from the person's access (lib/course-log-expiry.ts).
 */
import { createHash } from "node:crypto";
import type { Redis } from "@upstash/redis";
import { redisFromEnv } from "@/lib/redis-env";
import { isSelfTestId } from "@/lib/self-test-results";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";
import { MAX_REPORT_SECONDS } from "@/lib/watch-time";

export const LOG_KINDS = ["page", "done", "test", "video", "zoom"] as const;
export type LogKind = (typeof LOG_KINDS)[number];

/** What happened. `page` is a lesson page; `asset` a videos.yaml id. */
export type CourseUse =
  | { kind: "page" | "done" | "zoom"; page: string }
  | { kind: "test"; page: string; id: string; score: number; total: number }
  | { kind: "video"; asset: string; seconds: number };

export const LOGS_SET = "ap:logs";
/** About 60 KB in all. A course of 40 pages opened daily for a month is far below it. */
export const MAX_ENTRIES = 1000;
/** How long after access ends (or, without an end, after the last entry) the log is kept. */
export const KEEP_SECONDS = 365 * 24 * 3600;
export function personId(email: string): string {
  return createHash("sha256").update(normalizeEmail(email)).digest("hex");
}

export function isPersonId(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
}

/** The key of one person's log for one course; `person` is a personId. */
export function logKey(offering: string, person: string): string {
  if (!isSafeSlug(offering) || !isPersonId(person)) throw new Error("bad course log key");
  return `ap:log:${offering}:${person}`;
}

/** The person (personId) and course of a key in LOGS_SET, or null. */
export function parseLogKey(key: string): { offering: string; person: string } | null {
  const m = /^ap:log:([^:]+):([0-9a-f]{64})$/.exec(key);
  return m && isSafeSlug(m[1]) ? { offering: m[1]!, person: m[2]! } : null;
}

// ---- entries ----

/** Times are Unix seconds. `n`: how often (seconds played for a recording). `item`: see itemOf. */
export type LogEntry = { day: string; kind: LogKind; item: string; first: number; last: number; n: number; score?: number; total?: number };

function itemOf(use: CourseUse): string {
  if (use.kind === "video") return use.asset;
  return use.kind === "test" ? `${use.page}/${use.id}` : use.page;
}

const FIELD_RE = new RegExp(`^(\\d{4}-\\d{2}-\\d{2})\\|(${LOG_KINDS.join("|")})\\|([a-z0-9/-]{1,260})$`);
const VALUE_RE = /^(\d{1,11}),(\d{1,11}),(\d{1,9})(?:,(\d{1,2}),(\d{1,2}))?$/;

/** One field of the hash as an entry; null for the other fields and anything malformed. */
export function parseLogEntry(field: string, value: string): LogEntry | null {
  const f = FIELD_RE.exec(field);
  const v = VALUE_RE.exec(value);
  if (!f || !v) return null;
  const kind = f[2] as LogKind;
  const scored = v[4] !== undefined;
  if (scored !== (kind === "test")) return null;
  return { day: f[1]!, kind, item: f[3]!, first: Number(v[1]), last: Number(v[2]), n: Number(v[3]), ...(scored ? { score: Number(v[4]), total: Number(v[5]) } : {}) };
}

/** A log as read: entries oldest first. */
export type CourseLog = { email: string; offering: string; last: number; dropped: number; entries: LogEntry[] };

export function parseCourseLog(hash: Record<string, string>): CourseLog | null {
  if (!hash.email || !hash.course) return null;
  const entries = Object.entries(hash).flatMap(([f, v]) => parseLogEntry(f, v) ?? []);
  entries.sort((a, b) => a.first - b.first || a.kind.localeCompare(b.kind) || a.item.localeCompare(b.item));
  return { email: hash.email, offering: hash.course, last: Number(hash.last) || 0, dropped: Number(hash.dropped) || 0, entries };
}

// ---- Redis ----

/**
 * KEYS: the log, LOGS_SET. ARGV: field, now (s), email, course, MAX_ENTRIES, KEEP_SECONDS, then what
 * to add: "count" | "test", score, total | "video", seconds, MAX_REPORT_SECONDS. Returns what was added.
 *
 * `credited`: up to when played time has been counted. A report counts from there on (at most
 * MAX_REPORT_SECONDS back), so the total never runs ahead of the clock by more than that.
 */
export const RECORD_SCRIPT = `
local log, now, what = KEYS[1], tonumber(ARGV[2]), ARGV[7]
local add, first, tail = 1, now, ''
if what == 'video' then
  local from = math.max(tonumber(redis.call('HGET', log, 'credited') or '0'), now - tonumber(ARGV[9]))
  add = math.min(tonumber(ARGV[8]), now - from)
  if add < 1 then return 0 end
  redis.call('HSET', log, 'credited', string.format('%d', from + add))
  first = math.max(now - add, now - now % 86400)
elseif what == 'test' then
  tail = ',' .. ARGV[8] .. ',' .. ARGV[9]
end
local n, last = add, now
local cur = redis.call('HGET', log, ARGV[1])
if cur then
  local f, l, c = string.match(cur, '^(%d+),(%d+),(%d+)')
  if f then
    first = math.min(first, tonumber(f))
    last = math.max(last, tonumber(l))
    n = math.min(n + tonumber(c), 999999999)
  end
end
redis.call('HSET', log, ARGV[1], string.format('%d,%d,%d', first, last, n) .. tail, 'email', ARGV[3], 'course', ARGV[4])
redis.call('HDEL', log, 'ended', 'held')
if now > tonumber(redis.call('HGET', log, 'last') or '0') then redis.call('HSET', log, 'last', ARGV[2]) end
if not cur and redis.call('HLEN', log) > tonumber(ARGV[5]) then
  local e = {}
  for _, k in ipairs(redis.call('HKEYS', log)) do
    if string.find(k, '|', 1, true) then e[#e + 1] = k end
  end
  table.sort(e)
  local over = #e - tonumber(ARGV[5])
  for i = 1, over do redis.call('HDEL', log, e[i]) end
  if over > 0 then redis.call('HINCRBY', log, 'dropped', over) end
end
if redis.call('TTL', log) < tonumber(ARGV[6]) then redis.call('EXPIRE', log, ARGV[6]) end
redis.call('SADD', KEYS[2], log)
return add
`;

/**
 * KEYS: the log, LOGS_SET. ARGV: the \`last\` the new expiry was worked out from, the expiry (Unix s;
 * a past one deletes the log now), since when there is no access ('' while there is), \`held\` ('' for
 * none; LogMeta). Returns 1 when
 * set, 0 when the person was active in between (the next daily run looks again), -1 when the log is gone.
 */
export const EXPIRE_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  if redis.call('HGET', KEYS[1], 'last') ~= ARGV[1] then return 0 end
  if ARGV[3] == '' then redis.call('HDEL', KEYS[1], 'ended') else redis.call('HSET', KEYS[1], 'ended', ARGV[3]) end
  if ARGV[4] == '' then redis.call('HDEL', KEYS[1], 'held') else redis.call('HSET', KEYS[1], 'held', ARGV[4]) end
  redis.call('EXPIREAT', KEYS[1], ARGV[2])
  if redis.call('EXISTS', KEYS[1]) == 1 then return 1 end
end
redis.call('SREM', KEYS[2], KEYS[1])
return -1
`;

/**
 * KEYS: the log, LOGS_SET. ARGV: email, course, last, expiry (Unix s), since when there was no access
 * (or ''), MAX_ENTRIES, the copy's \`dropped\`, then field, value, … (all of them in one call). Adds only fields that aren't
 * there, and never shortens how long the log is kept. A log that is there already knows better whether
 * there is access. Over MAX_ENTRIES the oldest go, as when recording. \`dropped\` becomes the higher of
 * what the copy says plus its own entries that don't fit, and what it was plus the live entries that
 * went now. Not the sum: after an older copy, the live entries that go are ones a newer copy counted.
 * When the restore extends past the current TTL, any \`held\` note is cleared; when it stays within
 * an unreadable-access hold but exceeds \`held\`, \`held\` is raised so the next readable run keeps
 * the longer expiry (#425). Returns how many of the copy's entries it added and kept.
 */
export const RESTORE_SCRIPT = `
local added = 0
if ARGV[5] ~= '' and redis.call('EXISTS', KEYS[1]) == 0 then redis.call('HSET', KEYS[1], 'ended', ARGV[5]) end
local new = {}
for i = 8, #ARGV, 2 do
  if redis.call('HSETNX', KEYS[1], ARGV[i], ARGV[i + 1]) == 1 then
    added = added + 1
    new[ARGV[i]] = true
  end
end
redis.call('HSETNX', KEYS[1], 'email', ARGV[1])
redis.call('HSETNX', KEYS[1], 'course', ARGV[2])
local back, gone = 0, 0
if added > 0 and redis.call('HLEN', KEYS[1]) > tonumber(ARGV[6]) then
  local e = {}
  for _, k in ipairs(redis.call('HKEYS', KEYS[1])) do
    if string.find(k, '|', 1, true) then e[#e + 1] = k end
  end
  table.sort(e)
  for i = 1, #e - tonumber(ARGV[6]) do
    redis.call('HDEL', KEYS[1], e[i])
    if new[e[i]] then back = back + 1 else gone = gone + 1 end
  end
  added = added - back
end
local had = tonumber(redis.call('HGET', KEYS[1], 'dropped') or '0')
local dropped = math.max(had + gone, tonumber(ARGV[7]) + back)
if dropped > had then redis.call('HSET', KEYS[1], 'dropped', string.format('%d', dropped)) end
if tonumber(ARGV[3]) > tonumber(redis.call('HGET', KEYS[1], 'last') or '0') then redis.call('HSET', KEYS[1], 'last', ARGV[3]) end
local expiry = tonumber(ARGV[4])
if redis.call('TTL', KEYS[1]) < expiry - tonumber(redis.call('TIME')[1]) then
  redis.call('EXPIREAT', KEYS[1], ARGV[4])
  redis.call('HDEL', KEYS[1], 'held')
else
  local held = tonumber(redis.call('HGET', KEYS[1], 'held'))
  if held and expiry > held then redis.call('HSET', KEYS[1], 'held', ARGV[4]) end
end
redis.call('SADD', KEYS[2], KEYS[1])
return added
`;

/**
 * What the daily job needs to know about a log, in Unix seconds. `expiresAt`: null for none. `endedAt`:
 * since when the job has found no access, null while there is access (or it hasn't looked yet). `held`:
 * the expiry the log had before the job kept it longer because access couldn't be read.
 */
export type LogMeta = { key: string; email: string; offering: string; last: number; expiresAt: number | null; endedAt: number | null; held?: number };

/** What the platform needs from Redis for the log (tests run it on a real server, too). */
export interface CourseLogStore {
  record(offering: string, email: string, use: CourseUse, nowMs: number): Promise<number>;
  read(key: string): Promise<Record<string, string>>;
  readMany(keys: readonly string[]): Promise<Record<string, string>[]>;
  keys(): Promise<string[]>;
  /** For existing logs; keys whose log is gone are left out (and out of LOGS_SET). */
  metas(keys: readonly string[], nowMs: number): Promise<LogMeta[]>;
  /** Sets the times (LogMeta). */
  setExpiry(key: string, last: number, expiresAt: number, endedAt?: number | null, held?: number | null): Promise<number>;
  restore(log: { offering: string; email: string; last: number; expiresAt: number; endedAt?: number | null; dropped?: number; fields: Record<string, string> }): Promise<number>;
  /** Deletes the logs; returns how many there were. */
  remove(keys: readonly string[]): Promise<number>;
}

/** The script arguments for one use, validated: slugs only, so nothing free-form ends up in a field. */
export function recordArgs(offering: string, email: string, use: CourseUse, nowMs: number): string[] {
  const now = Math.floor(nowMs / 1000);
  const item = itemOf(use);
  const slugs = use.kind === "video" ? [use.asset] : [use.page];
  if (!slugs.every((s) => isSafeSlug(s)) || (use.kind === "test" && !isSelfTestId(use.id))) throw new Error("bad course log item");
  const whole = (n: number, min: number, max: number) => {
    if (!Number.isInteger(n) || n < min || n > max) throw new Error("bad course log number");
    return String(n);
  };
  return [
    `${new Date(now * 1000).toISOString().slice(0, 10)}|${use.kind}|${item}`,
    String(now),
    normalizeEmail(email),
    offering,
    String(MAX_ENTRIES),
    String(KEEP_SECONDS),
    ...(use.kind === "test"
      ? ["test", whole(use.score, 0, 50), whole(use.total, 1, 50)]
      : use.kind === "video"
        ? ["video", whole(use.seconds, 1, MAX_REPORT_SECONDS), String(MAX_REPORT_SECONDS)]
        : ["count"]),
  ];
}

type UpstashLike = Pick<Redis, "eval" | "hgetall" | "smembers" | "pipeline">;

/** HGETALL's reply: a list of names and values (automaticDeserialization is off), or an object. */
function hashOf(raw: unknown): Record<string, string> {
  const pairs: [unknown, unknown][] = Array.isArray(raw)
    ? raw.flatMap((k, i) => (i % 2 === 0 ? [[k, raw[i + 1]] as [unknown, unknown]] : []))
    : raw && typeof raw === "object"
      ? Object.entries(raw)
      : [];
  // No prototype: a field is only ever what Redis sent.
  const out: Record<string, string> = Object.create(null);
  for (const [k, v] of pairs) out[String(k)] = typeof v === "string" ? v : JSON.stringify(v);
  return out;
}

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export function upstashCourseLog(redis: UpstashLike): CourseLogStore {
  return {
    record: async (offering, email, use, nowMs) => Number(await redis.eval(RECORD_SCRIPT, [logKey(offering, personId(email)), LOGS_SET], recordArgs(offering, email, use, nowMs))),
    read: async (key) => hashOf(await redis.hgetall(key)),
    readMany: async (keys) => {
      const out: Record<string, string>[] = [];
      for (const some of chunks(keys, 50)) {
        const p = redis.pipeline();
        for (const k of some) p.hgetall(k);
        out.push(...((await p.exec()) as unknown[]).map(hashOf));
      }
      return out;
    },
    keys: async () => (await redis.smembers(LOGS_SET)).map(String).filter((k) => parseLogKey(k)).sort(),
    metas: async (keys, nowMs) => {
      const out: LogMeta[] = [];
      const gone: string[] = [];
      for (const some of chunks(keys, 100)) {
        const p = redis.pipeline();
        for (const k of some) p.hmget(k, "email", "course", "last", "ended", "held").ttl(k);
        const replies = (await p.exec()) as unknown[];
        some.forEach((key, i) => {
          const raw = replies[i * 2];
          const [email, offering, last, ended, held] = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? ["email", "course", "last", "ended", "held"].map((f) => (raw as Record<string, unknown>)[f]) : [];
          const ttl = Number(replies[i * 2 + 1]);
          if (!email || !offering) gone.push(key);
          else out.push({ key, email: String(email), offering: String(offering), last: Number(last) || 0, expiresAt: ttl >= 0 ? Math.floor(nowMs / 1000) + ttl : null, endedAt: Number(ended) || null, ...(Number(held) ? { held: Number(held) } : {}) });
        });
      }
      // The script checks again that there is no log, so one started just now stays listed.
      for (const k of gone) await redis.eval(EXPIRE_SCRIPT, [k, LOGS_SET], ["", "0", "", ""]);
      return out;
    },
    setExpiry: async (key, last, expiresAt, endedAt = null, held = null) =>
      Number(await redis.eval(EXPIRE_SCRIPT, [key, LOGS_SET], [String(last), String(expiresAt), String(endedAt ?? ""), String(held ?? "")])),
    restore: async ({ offering, email, last, expiresAt, endedAt, dropped, fields }) => {
      const args = [normalizeEmail(email), offering, String(last), String(expiresAt), String(endedAt ?? ""), String(MAX_ENTRIES), String(dropped ?? 0)];
      return Number(await redis.eval(RESTORE_SCRIPT, [logKey(offering, personId(email)), LOGS_SET], [...args, ...Object.entries(fields).flat()]));
    },
    remove: async (keys) => {
      if (!keys.length) return 0;
      const p = redis.pipeline();
      for (const k of keys) p.del(k).srem(LOGS_SET, k);
      return ((await p.exec()) as unknown[]).reduce<number>((n, r, i) => n + (i % 2 === 0 ? Number(r) : 0), 0);
    },
  };
}

let override: { store: CourseLogStore | null } | null = null;
const adapters = new WeakMap<object, CourseLogStore>();

/** The log's store, or null without Redis (then nothing is logged). */
export function courseLogStore(env: Record<string, string | undefined> = process.env): CourseLogStore | null {
  if (override) return override.store;
  const redis = redisFromEnv(env, { raw: true });
  if (!redis) return null;
  let a = adapters.get(redis);
  if (!a) adapters.set(redis, (a = upstashCourseLog(redis)));
  return a;
}

/** For tests: a store (or null for "no Redis"); undefined goes back to the env. */
export function setCourseLogStoreForTests(store: CourseLogStore | null | undefined): void {
  override = store === undefined ? null : { store };
}
