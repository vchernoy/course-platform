/**
 * Discount uses that count at once. `maxUses` and `maxUsesPerUser` count the enrollment records of the
 * running deployment (lib/discounts-load.ts discountUses), and a payment's record only gets there with
 * the next deploy. Until then the use is marked here, in Upstash Redis (lib/redis-env.ts), as soon as
 * Stripe reports the payment; a full refund marks it as given back.
 *
 * One sorted set per customer and Stripe mode, scored by the time of the mark, one member per checkout:
 *
 *   ap:uses:live:<customer> = { "paid cs_live_… <hash of the email> spring,early": 1800000000000, … }
 *
 * - The checkout session id (the credit's id for an enrollment paid with a credit) names the use, so a
 *   retried event is the same member, and a use whose record is deployed is never counted twice.
 * - "back" is a member of its own and always wins, so the order of the two events doesn't matter.
 * - A mark counts for MARK_DAYS, far longer than a deploy takes. After that the record speaks alone.
 *   (So a use whose enrollment file is deleted by hand within those days is free again only after them.)
 * - Only discounts with a limit are marked and looked up: without one there is no Redis call.
 * - Nothing personal is stored or logged: the email is hashed.
 *
 * Best effort: without Redis, or when it fails or is slow, only the deployed records count. Nobody who
 * has only started a checkout is counted, so two people on Stripe's page at the same time can both get
 * the last use (docs/discounts.md, "Use limits and timing").
 */
import { Redis } from "@upstash/redis";
import { normalizeCode, type DiscountRule } from "@/lib/discounts";
import { buyerHash, loadDiscountsForCustomer, NO_LIVE_USES, type LiveUses } from "@/lib/discounts-load";
import { redisCredentials } from "@/lib/redis-env";
import { stripeKeyMode } from "@/lib/stripe";

export const MARK_DAYS = 3;
const MARK_SECONDS = MARK_DAYS * 24 * 3600;
/** The most one mark or one look-up may take, retry included. */
const TIME_LIMIT_MS = 1500;

type Env = Record<string, string | undefined>;
/** The minimum of the Redis API used here (a fake in tests). */
export type LiveUseStore = {
  eval(script: string, keys: string[], args: string[]): Promise<unknown>;
  zrange(key: string, min: number, max: "+inf", opts: { byScore: true }): Promise<unknown[]>;
};

let cached: { key: string; store: LiveUseStore } | null = null;

/** A client of its own, with one quick retry and a time limit (the default retries for about 4 s). */
export function liveUseStore(env: Env = process.env): LiveUseStore | null {
  try {
    const creds = redisCredentials(env);
    if (!creds) return null;
    const { url, token } = creds;
    if (cached?.key !== url) {
      cached = { key: url, store: new Redis({ url, token, retry: { retries: 1, backoff: () => 100 }, signal: () => AbortSignal.timeout(TIME_LIMIT_MS) }) };
    }
    return cached.store;
  } catch (e) {
    console.error(`[discount-uses] Redis is not usable: ${e instanceof Error ? e.name : "error"}`);
    return null;
  }
}

async function inTime<T>(call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("no answer in time")), TIME_LIMIT_MS);
    });
    return await Promise.race([call, late]);
  } finally {
    clearTimeout(timer);
  }
}

// The client's errors may repeat the whole command.
const reason = (e: unknown) => (e instanceof Error ? e.message.split(", command was")[0] : "error");

// Test and live payments never share a count (lib/stripe.ts eventMatchesKeyMode).
const keyOf = (customer: string) => `ap:uses:${stripeKeyMode() ?? "any"}:${customer}`;

const hasLimit = (r: DiscountRule) => r.maxUses !== undefined || r.maxUsesPerUser !== undefined;

/** The customer's discounts with a limit. The error of an unreadable file may quote it, so it isn't logged. */
function limitedDiscounts(customer: string): DiscountRule[] {
  try {
    return loadDiscountsForCustomer(customer).config.discounts.filter(hasLimit);
  } catch {
    console.error(`[discount-uses] ${customer}: the discounts can't be read, so uses are counted after the next deploy`);
    return [];
  }
}

// Adds the mark (a retry renews it), drops the ones too old to count, and lets the key end with the last of them.
const MARK = 'redis.call("ZADD", KEYS[1], ARGV[1], ARGV[2]) redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", "(" .. ARGV[3]) return redis.call("EXPIRE", KEYS[1], ARGV[4])';

export type DiscountUse = { checkout: string; email: string; discounts?: readonly string[] };
type Opts = { store?: LiveUseStore | null; now?: number };

async function mark(kind: "paid" | "back", customer: string, use: DiscountUse, opts: Opts): Promise<void> {
  if (!use.discounts?.length) return;
  const store = opts.store === undefined ? liveUseStore() : opts.store;
  if (!store) return;
  const limited = new Set(limitedDiscounts(customer).map((r) => r.id));
  const ids = use.discounts.filter((id) => limited.has(id));
  if (!ids.length) return;
  const now = opts.now ?? Date.now();
  try {
    await inTime(store.eval(MARK, [keyOf(customer)], [String(now), `${kind} ${use.checkout} ${buyerHash(use.email)} ${ids.join(",")}`, String(now - MARK_SECONDS * 1000), String(MARK_SECONDS)]));
  } catch (e) {
    console.error(`[discount-uses] ${use.checkout}: not marked, it counts after the next deploy: ${reason(e)}`);
  }
}

/** Counts the discounts of a recorded enrollment at once. Safe to repeat; never throws. */
export async function markUse(customer: string, use: DiscountUse, opts: Opts = {}): Promise<void> {
  await mark("paid", customer, use, opts);
}

/** Gives the uses of a fully refunded payment back at once. Safe to repeat; never throws. */
export async function markUseBack(customer: string, use: DiscountUse, opts: Opts = {}): Promise<void> {
  await mark("back", customer, use, opts);
}

/**
 * The marks to count next to the deployed records, in one read for all discounts. Reads nothing when no
 * discount with a limit can matter: for a price (`codes`), only automatic ones and those whose code was
 * entered can; without `codes`, any for this course (the admin). Never throws.
 */
export async function liveUses(customer: string, offeringSlug: string, codes?: readonly string[], opts: Opts = {}): Promise<LiveUses> {
  const store = opts.store === undefined ? liveUseStore() : opts.store;
  if (!store) return NO_LIVE_USES;
  const now = opts.now ?? Date.now();
  const entered = new Set(codes?.map(normalizeCode));
  const matters = limitedDiscounts(customer).some(
    (r) =>
      (r.offerings === "all" || r.offerings.includes(offeringSlug)) &&
      (!codes || ((!r.code || entered.has(r.code)) && (r.endsMs === undefined || now < r.endsMs)))
  );
  if (!matters) return NO_LIVE_USES;
  try {
    return parseMarks(await inTime(store.zrange(keyOf(customer), now - MARK_SECONDS * 1000, "+inf", { byScore: true })));
  } catch (e) {
    console.error(`[discount-uses] ${customer}: not readable, counting deployed records only: ${reason(e)}`);
    return NO_LIVE_USES;
  }
}

function parseMarks(members: readonly unknown[]): LiveUses {
  const paid = new Map<string, { buyer: string; discounts: string[] }>();
  const back = new Set<string>();
  for (const m of members) {
    const [kind, checkout, buyer, ids] = String(m).split(" ");
    if (!checkout || !buyer || !ids) continue;
    if (kind === "back") back.add(checkout);
    else if (kind === "paid") paid.set(checkout, { buyer, discounts: ids.split(",") });
  }
  return { paid, back };
}
