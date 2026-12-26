/**
 * Daily email budget for Resend. Every email the platform sends goes through sendViaResend, which
 * counts recipients per UTC day, skips less important emails as the day's limit nears, and alerts
 * the owner. Resend Free allows 100 emails a day (each To/CC/BCC recipient counts, and so do received
 * inbound emails); over it Resend refuses and nothing is queued. Received emails are counted apart:
 * anyone can send them, so they never hold back an essential email.
 *
 *   RESEND_DAILY_LIMIT  emails a day (default 100); "0" or "none": no limit, nothing is skipped (the
 *                       count is still kept, for the admin page)
 *   RESEND_WARN_AT      from this count low-priority emails are skipped and the owner is alerted
 *                       (default 80, i.e. 80% of the limit)
 *
 * Priorities, with limit L and warn W (defaults 100 / 80). An email of n recipients goes only if the
 * count after it stays within its priority's cap, so a batch fits entirely or is skipped:
 *
 *   low        team notifications, alerts, anything else       cap W        (sent + received < 80)
 *   normal     session reminders to students                   cap L - 10   (sent + received < 90)
 *   essential  welcome emails, replies to students/visitors,   cap L        (sent < 100)
 *              the budget alert itself
 *
 * With many received emails an essential one may still be refused by Resend, which counts both
 * together; then the day is marked exhausted, as below.
 *
 * Counting: Upstash Redis (the same env as lib/referral-stats.ts), key ap:mail:<yyyymmdd> (UTC),
 * INCRBY the recipients before sending and DECRBY back when the email is skipped or not accepted,
 * so concurrent sends can't overshoot and only accepted emails stay counted. Received emails are in
 * ap:mail:<yyyymmdd>:in (recordReceivedEmail). Both expire after 3 days.
 * Without Redis, or when Redis fails, an in-process counter is used instead: per server instance,
 * best effort (Vercel runs several), so it under-counts. A Redis error never blocks a send, and the
 * Redis calls of one send take at most REDIS_LIMIT_MS in total: callers give up on the whole send
 * after a few seconds (alerts after 4), so a Redis that doesn't answer must leave time for the email.
 *
 * Idempotent replays: a send with an Idempotency-Key header that Resend already accepted (recorded
 * in ap:mail:idem:<sha256(key)> for 26 h, Resend keeps keys 24 h; in-process without Redis) is sent
 * without counting or gating: Resend replays the earlier result and sends no new email, so a rerun
 * of the reminders job neither uses budget again nor is blocked from reaching people not yet sent.
 *
 * When Resend answers 429 with a quota error (or a 429 that isn't plainly its per-second rate
 * limit), the day is marked exhausted (ap:mail:<day>:full) and later sends today are skipped at once.
 *
 * Alerts (lib/alerts.ts, Slack and email): once a day when sent + received reach W, once when the
 * sent emails reach the limit or Resend refuses for quota. No addresses in alerts or logs: counts only.
 */
import { logErrorText } from "@/lib/log-error";
import { createHash } from "node:crypto";
import { Redis } from "@upstash/redis";
import { redisCredentials } from "@/lib/redis-env";
import { sendAlert } from "@/lib/alerts";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export type EmailPriority = "essential" | "normal" | "low";

/** The minimum of the Redis API used here (a fake in tests). */
export type BudgetStore = Pick<Redis, "incrby" | "decrby" | "expire" | "get" | "set">;

export const RESEND_URL = "https://api.resend.com/emails";
const TTL_S = 3 * 24 * 3600;
const REDIS_LIMIT_MS = 1500;
/**
 * At least this long, whatever the send has used, for what counts the whole day on every instance:
 * giving back a reservation (`giveBack`), and marking the day exhausted.
 */
const DAY_WIDE_LIMIT_MS = 700;

/** The JSON body of a Resend send (only the recipient fields matter here). */
export type ResendPayload = { to: string | readonly string[]; cc?: string | readonly string[]; bcc?: string | readonly string[] } & Record<string, unknown>;

export type BudgetConfig = { limit: number | null; warnAt: number };

export function budgetConfig(env: Env = process.env): BudgetConfig {
  const rawLimit = env.RESEND_DAILY_LIMIT?.trim().toLowerCase();
  let limit: number | null = 100;
  if (rawLimit === "0" || rawLimit === "none") limit = null;
  else if (rawLimit && /^\d+$/.test(rawLimit)) limit = Number(rawLimit);
  const rawWarn = env.RESEND_WARN_AT?.trim();
  // Default: 80% of the limit (80 of 100).
  let warnAt = rawWarn && /^\d+$/.test(rawWarn) ? Number(rawWarn) : limit === null ? 80 : Math.round(limit * 0.8);
  if (limit !== null) warnAt = Math.min(warnAt, limit);
  return { limit, warnAt };
}

/** The highest count after the send that a priority may reach; null: no limit. */
export function priorityCap(priority: EmailPriority, config: BudgetConfig): number | null {
  const { limit, warnAt } = config;
  if (limit === null) return null;
  if (priority === "essential") return limit;
  if (priority === "normal") return Math.min(limit, Math.max(warnAt, limit - 10));
  return warnAt;
}

/** Whether an email of `recipients` may go when `sentToday` were already sent and `receivedToday` received. */
export function budgetAllows(priority: EmailPriority, sentToday: number, recipients: number, config: BudgetConfig, receivedToday = 0): boolean {
  const cap = priorityCap(priority, config);
  return cap === null || sentToday + (priority === "essential" ? 0 : receivedToday) + recipients <= cap;
}

export function recipientCount(payload: Pick<ResendPayload, "to" | "cc" | "bcc">): number {
  const n = (v: string | readonly string[] | undefined) => (v === undefined ? 0 : typeof v === "string" ? (v.trim() ? 1 : 0) : v.length);
  return n(payload.to) + n(payload.cc) + n(payload.bcc);
}

export function budgetDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10).replace(/-/g, "");
}

let cached: { key: string; store: BudgetStore } | null = null;

export function budgetStore(env: Env = process.env): BudgetStore | null {
  const creds = redisCredentials(env);
  if (!creds) return null;
  const { url, token } = creds;
  // A client of its own, with one quick retry and a time limit per call (the default is 5 retries
  // over about 4 s and no limit).
  if (cached?.key !== url) {
    cached = { key: url, store: new Redis({ url, token, retry: { retries: 1, backoff: () => 100 }, signal: () => AbortSignal.timeout(REDIS_LIMIT_MS) }) };
  }
  return cached.store;
}

// In-process fallback: per server instance, best effort. Only today's day is kept.
let memory: { day: string; count: number; received: number; flags: Set<string> } = { day: "", count: 0, received: 0, flags: new Set() };
function mem(day: string) {
  if (memory.day !== day) memory = { day, count: 0, received: 0, flags: new Set() };
  return memory;
}

// Idempotency keys Resend accepted (in-process fallback): hashed key -> expiry ms.
const IDEM_TTL_S = 26 * 3600;
const MAX_IDEM = 10_000;
const idemMemory = new Map<string, number>();

/** For tests. */
export function resetEmailBudgetMemory(): void {
  memory = { day: "", count: 0, received: 0, flags: new Set() };
  idemMemory.clear();
}

function idempotencyKey(headers: Record<string, string> | undefined): string | null {
  for (const [k, v] of Object.entries(headers ?? {})) {
    if (k.toLowerCase() === "idempotency-key" && v) return `ap:mail:idem:${createHash("sha256").update(v).digest("hex")}`;
  }
  return null;
}

async function idemSeen(ctx: Ctx, key: string, nowMs: number): Promise<boolean> {
  const r = await tryRedis(ctx, (store) => store.get(key));
  if (r) return r.value !== null;
  const exp = idemMemory.get(key);
  return exp !== undefined && exp > nowMs;
}

async function idemRecord(ctx: Ctx, key: string, nowMs: number): Promise<void> {
  if (await tryRedis(ctx, (store) => store.set(key, 1, { ex: IDEM_TTL_S }))) return;
  if (idemMemory.size >= MAX_IDEM) idemMemory.clear(); // only a cache: forgetting means counting a replay again
  idemMemory.set(key, nowMs + IDEM_TTL_S * 1000);
}

function logRedis(e: unknown): void {
  console.error(`[email-budget] Redis unavailable, counting on this instance only: ${logErrorText(e)}`);
}

/**
 * One send. `redisMs`: the time its Redis calls may still take; null store: count in memory.
 * `reservedInRedis`: Redis confirmed the reservation (otherwise it is in memory).
 */
type Ctx = { store: BudgetStore | null; day: string; redisMs: number; reservedInRedis?: boolean };

/** Runs one Redis call of a send; null when it fails or the send's Redis time is used up (count in memory). */
async function tryRedis<T>(ctx: Ctx, call: (store: BudgetStore) => Promise<T>): Promise<{ value: T } | null> {
  if (!ctx.store || ctx.redisMs <= 0) return null;
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("no answer in time")), ctx.redisMs);
    });
    return { value: await Promise.race([call(ctx.store), late]) };
  } catch (e) {
    logRedis(e);
    return null;
  } finally {
    clearTimeout(timer);
    ctx.redisMs -= performance.now() - started;
  }
}

const countKey = (day: string) => `ap:mail:${day}`;
const receivedKey = (day: string) => `ap:mail:${day}:in`;
const flagKey = (day: string, flag: string) => `ap:mail:${day}:${flag}`;

/** Adds n (may be negative) and returns the new count. Falls back to memory on a Redis error. */
async function add(ctx: Ctx, n: number): Promise<number> {
  const key = countKey(ctx.day);
  const r = await tryRedis(ctx, (store) => (n >= 0 ? store.incrby(key, n) : store.decrby(key, -n)));
  if (n > 0) ctx.reservedInRedis = r !== null;
  if (r) {
    await tryRedis(ctx, (store) => store.expire(key, TTL_S)); // counted already; the next send sets it again
    return Number(r.value);
  }
  return addInMemory(ctx, n);
}

function addInMemory(ctx: Ctx, n: number): number {
  const m = mem(ctx.day);
  m.count = Math.max(0, m.count + n);
  return m.count;
}

/**
 * Gives back n reserved for an email that wasn't sent. It gets its own time even when slow calls used
 * up the send's: a reservation left in Redis would count against the whole day.
 */
async function giveBack(ctx: Ctx, n: number): Promise<number> {
  // Counted in memory: Redis never got it, so it isn't taken off there either.
  if (!ctx.reservedInRedis) return addInMemory(ctx, -n);
  ctx.redisMs = Math.max(ctx.redisMs, DAY_WIDE_LIMIT_MS);
  return add(ctx, -n);
}

/** Emails received today; from this instance's memory on a Redis error. */
async function receivedToday(ctx: Ctx): Promise<number> {
  const r = await tryRedis(ctx, (store) => store.get(receivedKey(ctx.day)));
  if (r) return Number(r.value ?? 0) || 0;
  return mem(ctx.day).received;
}

async function hasFlag(ctx: Ctx, flag: string): Promise<boolean> {
  const r = await tryRedis(ctx, (store) => store.get(flagKey(ctx.day, flag)));
  if (r) return r.value !== null;
  return mem(ctx.day).flags.has(flag);
}

/** Sets a flag for the day; true only for the caller that set it first (SET NX). */
async function setFlagOnce(ctx: Ctx, flag: string): Promise<boolean> {
  const r = await tryRedis(ctx, (store) => store.set(flagKey(ctx.day, flag), 1, { nx: true, ex: TTL_S }));
  if (r) return r.value === "OK";
  const m = mem(ctx.day);
  if (m.flags.has(flag)) return false;
  m.flags.add(flag);
  return true;
}

/** `count`: emails sent; `received`: emails received, which Resend counts toward the same limit. */
export type BudgetStatus = { day: string; count: number; received: number; limit: number | null; warnAt: number; exhausted: boolean; shared: boolean };

/** Today's count for the admin page. `shared`: from Redis (all instances) rather than this instance. */
export async function emailBudgetStatus(opts: { env?: Env; store?: BudgetStore | null; now?: () => number } = {}): Promise<BudgetStatus> {
  const env = opts.env ?? process.env;
  const { limit, warnAt } = budgetConfig(env);
  const day = budgetDay((opts.now ?? Date.now)());
  const store = opts.store === undefined ? budgetStore(env) : opts.store;
  if (store) {
    try {
      const [count, received, full] = await Promise.all([store.get(countKey(day)), store.get(receivedKey(day)), store.get(flagKey(day, "full"))]);
      return { day, count: Number(count ?? 0) || 0, received: Number(received ?? 0) || 0, limit, warnAt, exhausted: full !== null, shared: true };
    } catch (e) {
      logRedis(e);
    }
  }
  const m = mem(day);
  return { day, count: m.count, received: m.received, limit, warnAt, exhausted: m.flags.has("full"), shared: false };
}

/** Counts one received email: it uses the day's quota at Resend, but never blocks an essential email. */
export async function recordReceivedEmail(opts: { env?: Env; store?: BudgetStore | null; now?: () => number } = {}): Promise<void> {
  const env = opts.env ?? process.env;
  const store = opts.store === undefined ? budgetStore(env) : opts.store;
  const day = budgetDay((opts.now ?? Date.now)());
  if (store) {
    try {
      await store.incrby(receivedKey(day), 1);
      await store.expire(receivedKey(day), TTL_S);
      return;
    } catch (e) {
      logRedis(e);
    }
  }
  mem(day).received++;
}

function budgetMessage(count: number, received: number, limit: number, full: boolean): string {
  const today = received ? `${count} emails sent and ${received} received today (UTC), of ${limit} in total` : `${count} of ${limit} emails sent today (UTC)`;
  return full
    ? `Resend: ${today}; the daily limit is reached and every email is skipped until 00:00 UTC. Upgrade Resend to Pro to lift the daily limit.`
    : `Resend: ${today}. Low-priority emails (team notifications) are now skipped; upgrade Resend to Pro to lift the daily limit.`;
}

async function budgetAlert(ctx: Ctx, flag: "warned" | "limit", count: number, received: number, limit: number, opts: { env: Env; fetch: Fetch; now?: () => number }): Promise<void> {
  if (!(await setFlagOnce(ctx, flag))) return;
  // The alert's own email is essential and must not raise budget alerts again (no recursion).
  await sendAlert({ title: budgetMessage(count, received, limit, flag === "limit") }, { env: opts.env, fetch: opts.fetch, priority: "essential", budgetAlerts: false, store: ctx.store, now: opts.now }).catch(() => undefined);
}

/** A 429 (or quota error) that means today's quota is used up, not Resend's per-second rate limit. */
async function quotaRefusal(res: Response): Promise<boolean> {
  if (res.status !== 429 && res.status !== 403 && res.status !== 422) return false;
  let name = "";
  try {
    const body = typeof res.clone === "function" ? await res.clone().text() : "";
    name = String((JSON.parse(body) as { name?: unknown }).name ?? "");
  } catch {
    // not JSON
  }
  if (/quota/i.test(name)) return true;
  return res.status === 429 && !/rate_limit/i.test(name);
}

export type SendViaResendOpts = {
  apiKey: string;
  priority: EmailPriority;
  env?: Env;
  fetch?: Fetch;
  /** Redis or a fake; null forces the in-process counter; undefined builds it from env. */
  store?: BudgetStore | null;
  signal?: AbortSignal;
  /** Extra headers, e.g. an idempotency key. */
  headers?: Record<string, string>;
  now?: () => number;
  /** false for the budget alert's own email (no recursion). Default true. */
  budgetAlerts?: boolean;
  /** Log label, e.g. "help". */
  label?: string;
};

/**
 * Sends one email through Resend within the day's budget. Returns Resend's Response (the caller
 * checks res.ok as before), or "skipped-budget" when the email wasn't sent to keep within the daily
 * limit. Network errors are thrown as fetch would (after giving the reserved count back).
 */
export async function sendViaResend(payload: ResendPayload, opts: SendViaResendOpts): Promise<Response | "skipped-budget"> {
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetch ?? fetch;
  const config = budgetConfig(env);
  const n = recipientCount(payload);
  const nowMs = (opts.now ?? Date.now)();
  const ctx: Ctx = { store: opts.store === undefined ? budgetStore(env) : opts.store, day: budgetDay(nowMs), redisMs: REDIS_LIMIT_MS };
  const alerts = opts.budgetAlerts !== false;
  const label = opts.label ?? "email";
  const post = () =>
    fetchImpl(RESEND_URL, {
      method: "POST",
      signal: opts.signal,
      headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json", ...opts.headers },
      body: JSON.stringify(payload),
    });

  // A replay of a request Resend already accepted sends no new email: no count, no gate.
  const idem = idempotencyKey(opts.headers);
  if (idem && (await idemSeen(ctx, idem, nowMs))) return post();

  if (config.limit !== null && (await hasFlag(ctx, "full"))) {
    console.warn(`[email-budget] ${label}: skipped (${opts.priority}, ${n} recipient(s)): Resend's daily quota is used up`);
    return "skipped-budget";
  }
  const received = await receivedToday(ctx);
  // Reserve first (atomic), give back if over the cap or not accepted.
  const after = await add(ctx, n);
  if (!budgetAllows(opts.priority, after - n, n, config, received)) {
    await giveBack(ctx, n);
    const before = after - n;
    console.warn(`[email-budget] ${label}: skipped (${opts.priority}, ${n} recipient(s)): ${before} sent and ${received} received of ${config.limit} today (UTC)`);
    if (alerts && config.limit !== null) {
      const to = { env, fetch: fetchImpl, now: opts.now };
      if (before >= config.limit) await budgetAlert(ctx, "limit", before, received, config.limit, to);
      // Received emails alone can bring the day here without any send crossing the warn level.
      else if (received && before + received >= config.warnAt) await budgetAlert(ctx, "warned", before, received, config.limit, to);
    }
    return "skipped-budget";
  }
  let res: Response;
  try {
    res = await post();
  } catch (e) {
    await giveBack(ctx, n);
    throw e;
  }
  if (!res.ok) {
    const count = await giveBack(ctx, n);
    if (await quotaRefusal(res)) {
      // The other instances must learn of it too, also when Redis was slow or away before.
      ctx.redisMs = Math.max(ctx.redisMs, DAY_WIDE_LIMIT_MS);
      await setFlagOnce(ctx, "full");
      console.error(`[email-budget] ${label}: Resend refused for quota (HTTP ${res.status}); emails are skipped for the rest of the day (UTC)`);
      if (alerts) await budgetAlert(ctx, "limit", count, received, config.limit ?? count, { env, fetch: fetchImpl, now: opts.now });
    }
    return res;
  }
  if (idem) await idemRecord(ctx, idem, nowMs);
  if (alerts && config.limit !== null) {
    if (after >= config.limit) await budgetAlert(ctx, "limit", after, received, config.limit, { env, fetch: fetchImpl, now: opts.now });
    else if (after + received >= config.warnAt) await budgetAlert(ctx, "warned", after, received, config.limit, { env, fetch: fetchImpl, now: opts.now });
  }
  return res;
}
