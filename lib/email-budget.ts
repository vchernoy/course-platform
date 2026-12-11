/**
 * Daily email budget for Resend. Every email the platform sends goes through sendViaResend, which
 * counts recipients per UTC day, skips less important emails as the day's limit nears, and alerts
 * the owner. Resend Free allows 100 emails a day (each To/CC/BCC recipient counts, and so do received
 * inbound emails); over it Resend refuses and nothing is queued.
 *
 *   RESEND_DAILY_LIMIT  emails a day (default 100); "0" or "none": no limit, nothing is skipped (the
 *                       count is still kept, for the admin page)
 *   RESEND_WARN_AT      from this count low-priority emails are skipped and the owner is alerted
 *                       (default 80, i.e. 80% of the limit)
 *
 * Priorities, with limit L and warn W (defaults 100 / 80). An email of n recipients goes only if the
 * count after it stays within its priority's cap, so a batch fits entirely or is skipped:
 *
 *   low        team notifications, alerts, anything else       cap W        (sent while count < 80)
 *   normal     session reminders to students                   cap L - 10   (count < 90)
 *   essential  welcome emails, replies to students/visitors,   cap L        (count < 100)
 *              the budget alert itself
 *
 * Counting: Upstash Redis (the same env as lib/referral-stats.ts), key ap:mail:<yyyymmdd> (UTC),
 * INCRBY the recipients before sending and DECRBY back when the email is skipped or not accepted,
 * so concurrent sends can't overshoot and only accepted emails stay counted. Expires after 3 days.
 * Without Redis, or when Redis fails, an in-process counter is used instead: per server instance,
 * best effort (Vercel runs several), so it under-counts. A Redis error never blocks a send.
 *
 * Idempotent replays: a send with an Idempotency-Key header that Resend already accepted (recorded
 * in ap:mail:idem:<sha256(key)> for 26 h, Resend keeps keys 24 h; in-process without Redis) is sent
 * without counting or gating: Resend replays the earlier result and sends no new email, so a rerun
 * of the reminders job neither uses budget again nor is blocked from reaching people not yet sent.
 *
 * When Resend answers 429 with a quota error (or a 429 that isn't plainly its per-second rate
 * limit), the day is marked exhausted (ap:mail:<day>:full) and later sends today are skipped at once.
 *
 * Alerts (lib/alerts.ts, Slack and email): once a day when the count reaches W, once when the limit
 * is reached or Resend refuses for quota. No addresses in alerts or logs: counts only.
 */
import { createHash } from "node:crypto";
import { Redis } from "@upstash/redis";
import { sendAlert } from "@/lib/alerts";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export type EmailPriority = "essential" | "normal" | "low";

/** The minimum of the Redis API used here (a fake in tests). */
export type BudgetStore = Pick<Redis, "incrby" | "decrby" | "expire" | "get" | "set">;

export const RESEND_URL = "https://api.resend.com/emails";
const TTL_S = 3 * 24 * 3600;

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

/** Whether an email of `recipients` may go when `sentToday` were already sent. */
export function budgetAllows(priority: EmailPriority, sentToday: number, recipients: number, config: BudgetConfig): boolean {
  const cap = priorityCap(priority, config);
  return cap === null || sentToday + recipients <= cap;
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
  const url = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  if (!url || !token) return null;
  if (cached?.key !== url) cached = { key: url, store: new Redis({ url, token }) };
  return cached.store;
}

// In-process fallback: per server instance, best effort. Only today's day is kept.
let memory: { day: string; count: number; flags: Set<string> } = { day: "", count: 0, flags: new Set() };
function mem(day: string) {
  if (memory.day !== day) memory = { day, count: 0, flags: new Set() };
  return memory;
}

// Idempotency keys Resend accepted (in-process fallback): hashed key -> expiry ms.
const IDEM_TTL_S = 26 * 3600;
const MAX_IDEM = 10_000;
const idemMemory = new Map<string, number>();

/** For tests. */
export function resetEmailBudgetMemory(): void {
  memory = { day: "", count: 0, flags: new Set() };
  idemMemory.clear();
}

function idempotencyKey(headers: Record<string, string> | undefined): string | null {
  for (const [k, v] of Object.entries(headers ?? {})) {
    if (k.toLowerCase() === "idempotency-key" && v) return `ap:mail:idem:${createHash("sha256").update(v).digest("hex")}`;
  }
  return null;
}

async function idemSeen(store: BudgetStore | null, key: string, nowMs: number): Promise<boolean> {
  if (store) {
    try {
      return (await store.get(key)) !== null;
    } catch (e) {
      logRedis(e);
    }
  }
  const exp = idemMemory.get(key);
  return exp !== undefined && exp > nowMs;
}

async function idemRecord(store: BudgetStore | null, key: string, nowMs: number): Promise<void> {
  if (store) {
    try {
      await store.set(key, 1, { ex: IDEM_TTL_S });
      return;
    } catch (e) {
      logRedis(e);
    }
  }
  if (idemMemory.size >= MAX_IDEM) idemMemory.clear(); // only a cache: forgetting means counting a replay again
  idemMemory.set(key, nowMs + IDEM_TTL_S * 1000);
}

function logRedis(e: unknown): void {
  console.error(`[email-budget] Redis unavailable, counting on this instance only: ${e instanceof Error ? e.message : "error"}`);
}

type Ctx = { store: BudgetStore | null; day: string };
const countKey = (day: string) => `ap:mail:${day}`;
const flagKey = (day: string, flag: string) => `ap:mail:${day}:${flag}`;

/** Adds n (may be negative) and returns the new count. Falls back to memory on a Redis error. */
async function add(ctx: Ctx, n: number): Promise<number> {
  if (ctx.store) {
    try {
      const key = countKey(ctx.day);
      const v = n >= 0 ? await ctx.store.incrby(key, n) : await ctx.store.decrby(key, -n);
      await ctx.store.expire(key, TTL_S);
      return Number(v);
    } catch (e) {
      logRedis(e);
    }
  }
  const m = mem(ctx.day);
  m.count = Math.max(0, m.count + n);
  return m.count;
}

async function hasFlag(ctx: Ctx, flag: string): Promise<boolean> {
  if (ctx.store) {
    try {
      return (await ctx.store.get(flagKey(ctx.day, flag))) !== null;
    } catch (e) {
      logRedis(e);
    }
  }
  return mem(ctx.day).flags.has(flag);
}

/** Sets a flag for the day; true only for the caller that set it first (SET NX). */
async function setFlagOnce(ctx: Ctx, flag: string): Promise<boolean> {
  if (ctx.store) {
    try {
      return (await ctx.store.set(flagKey(ctx.day, flag), 1, { nx: true, ex: TTL_S })) === "OK";
    } catch (e) {
      logRedis(e);
    }
  }
  const m = mem(ctx.day);
  if (m.flags.has(flag)) return false;
  m.flags.add(flag);
  return true;
}

export type BudgetStatus = { day: string; count: number; limit: number | null; warnAt: number; exhausted: boolean; shared: boolean };

/** Today's count for the admin page. `shared`: from Redis (all instances) rather than this instance. */
export async function emailBudgetStatus(opts: { env?: Env; store?: BudgetStore | null; now?: () => number } = {}): Promise<BudgetStatus> {
  const env = opts.env ?? process.env;
  const { limit, warnAt } = budgetConfig(env);
  const day = budgetDay((opts.now ?? Date.now)());
  const store = opts.store === undefined ? budgetStore(env) : opts.store;
  if (store) {
    try {
      const [count, full] = await Promise.all([store.get(countKey(day)), store.get(flagKey(day, "full"))]);
      return { day, count: Number(count ?? 0) || 0, limit, warnAt, exhausted: full !== null, shared: true };
    } catch (e) {
      logRedis(e);
    }
  }
  const m = mem(day);
  return { day, count: m.count, limit, warnAt, exhausted: m.flags.has("full"), shared: false };
}

/** Counts emails the platform didn't send but that use the day's quota (e.g. received inbound emails). */
export async function recordEmailUsage(n: number, opts: { env?: Env; store?: BudgetStore | null; now?: () => number } = {}): Promise<number> {
  const env = opts.env ?? process.env;
  const ctx: Ctx = { store: opts.store === undefined ? budgetStore(env) : opts.store, day: budgetDay((opts.now ?? Date.now)()) };
  return add(ctx, n);
}

function budgetMessage(count: number, limit: number, full: boolean): string {
  return full
    ? `Resend: ${count} of ${limit} emails sent today (UTC); the daily limit is reached and every email is skipped until 00:00 UTC. Upgrade Resend to Pro to lift the daily limit.`
    : `Resend: ${count} of ${limit} emails sent today (UTC). Low-priority emails (team notifications) are now skipped; upgrade Resend to Pro to lift the daily limit.`;
}

async function budgetAlert(ctx: Ctx, flag: "warned" | "limit", count: number, limit: number, opts: { env: Env; fetch: Fetch; now?: () => number }): Promise<void> {
  if (!(await setFlagOnce(ctx, flag))) return;
  // The alert's own email is essential and must not raise budget alerts again (no recursion).
  await sendAlert({ title: budgetMessage(count, limit, flag === "limit") }, { env: opts.env, fetch: opts.fetch, priority: "essential", budgetAlerts: false, store: ctx.store, now: opts.now }).catch(() => undefined);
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
  const ctx: Ctx = { store: opts.store === undefined ? budgetStore(env) : opts.store, day: budgetDay(nowMs) };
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
  if (idem && (await idemSeen(ctx.store, idem, nowMs))) return post();

  if (config.limit !== null && (await hasFlag(ctx, "full"))) {
    console.warn(`[email-budget] ${label}: skipped (${opts.priority}, ${n} recipient(s)): Resend's daily quota is used up`);
    return "skipped-budget";
  }
  // Reserve first (atomic), give back if over the cap or not accepted.
  const after = await add(ctx, n);
  if (!budgetAllows(opts.priority, after - n, n, config)) {
    await add(ctx, -n);
    console.warn(`[email-budget] ${label}: skipped (${opts.priority}, ${n} recipient(s)): ${after - n} of ${config.limit} sent today (UTC)`);
    if (alerts && config.limit !== null && after - n >= config.limit) await budgetAlert(ctx, "limit", after - n, config.limit, { env, fetch: fetchImpl, now: opts.now });
    return "skipped-budget";
  }
  let res: Response;
  try {
    res = await post();
  } catch (e) {
    await add(ctx, -n);
    throw e;
  }
  if (!res.ok) {
    const count = await add(ctx, -n);
    if (await quotaRefusal(res)) {
      await setFlagOnce(ctx, "full");
      console.error(`[email-budget] ${label}: Resend refused for quota (HTTP ${res.status}); emails are skipped for the rest of the day (UTC)`);
      if (alerts) await budgetAlert(ctx, "limit", count, config.limit ?? count, { env, fetch: fetchImpl, now: opts.now });
    }
    return res;
  }
  if (idem) await idemRecord(ctx.store, idem, nowMs);
  if (alerts && config.limit !== null) {
    if (after >= config.limit) await budgetAlert(ctx, "limit", after, config.limit, { env, fetch: fetchImpl, now: opts.now });
    else if (after >= config.warnAt) await budgetAlert(ctx, "warned", after, config.limit, { env, fetch: fetchImpl, now: opts.now });
  }
  return res;
}
