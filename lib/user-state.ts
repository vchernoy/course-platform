/**
 * Per-person state (progress, self-test results, last opened pages, Telegram link, live Zoom payment
 * state, referral clicks) in Upstash Redis, keyed by the person's verified, normalized email. Clerk is only the
 * login: Clerk user ids differ between Clerk applications (one per custom domain), the email does
 * not. See docs/user-state.md.
 *
 * - One hash per person, `ap:user:<sha256 of the email>` (no email in any key), fields `email`,
 *   `progress`, `selftests`, `lastPages`, `telegram`, `zoomPayments`, `referrals` (JSON), `migrated`
 *   (JSON: Clerk user id → ISO time its metadata was copied), `clerkId` (the Clerk user that wrote last)
 *   and `updatedAt`. The set `ap:users` lists every person's key (reports, the daily backup).
 * - Writes keep Clerk's metadata semantics: the callers' patches deep-merge (null removes a key),
 *   applied with a compare-and-set script, so concurrent writes never lose each other's changes
 *   (Upstash's REST API has no WATCH).
 * - Migration is lazy: the first read or write for a Clerk user copies that user's Clerk
 *   privateMetadata in, never overwriting what Redis already has, and records the Clerk user id in
 *   `migrated`. Clerk metadata is never deleted (rollback safety). A daily sweep
 *   (sweepClerkUsers) migrates everyone else.
 * - Without Redis (local development, tests) or for an account without a verified email, the
 *   state stays in Clerk privateMetadata exactly as before.
 * - Failures: a read error falls back to the Clerk metadata (unless `strict`), a write error
 *   throws; both alert the owner (at most once an hour per kind on a server).
 */
import { createHash } from "node:crypto";
import { clerkClient } from "@clerk/nextjs/server";
import type { Redis } from "@upstash/redis";
import { sendAlert } from "@/lib/alerts";
import { logErrorText } from "@/lib/log-error";
import { redisFromEnv } from "@/lib/redis-env";
import { normalizeEmail } from "@/lib/students";
import { verifiedAccountEmail } from "@/lib/verified-email";

export const STATE_FIELDS = ["progress", "selftests", "lastPages", "telegram", "zoomPayments", "referrals"] as const;
export type StateField = (typeof STATE_FIELDS)[number];
/** Field → stored value (like the matching keys of Clerk privateMetadata); absent when nothing is stored. */
export type StateValues = Partial<Record<StateField, unknown>>;

export const PEOPLE_SET = "ap:users";

export function personKey(email: string): string {
  return `ap:user:${createHash("sha256").update(normalizeEmail(email)).digest("hex")}`;
}

export type CasChange = { field: string; expected: string | null; next: string | null };
export type CasMeta = { email: string; clerkId?: string; updatedAt: string };

/** What this module needs from Redis (strings exactly as stored; a fake in tests). */
export interface UserStateRedis {
  hmget(key: string, fields: readonly string[]): Promise<(string | null)[]>;
  hmgetMany(keys: readonly string[], fields: readonly string[]): Promise<(string | null)[][]>;
  /**
   * Atomically: only while every listed field still holds its `expected` (null: absent), sets each
   * to its `next` (null: only checked, left as is). In the same step: `updatedAt`, `email` if
   * absent, `clerkId` if given, and the key joins PEOPLE_SET. True when set.
   */
  cas(key: string, changes: readonly CasChange[], meta: CasMeta): Promise<boolean>;
  smembers(set: string): Promise<string[]>;
}

export const CAS_SCRIPT = `
local n = tonumber(ARGV[1])
for i = 0, n - 1 do
  local b = 2 + i * 4
  local cur = redis.call('HGET', KEYS[1], ARGV[b])
  if ARGV[b + 1] == '1' then
    if cur then return 0 end
  elseif cur ~= ARGV[b + 2] then
    return 0
  end
end
for i = 0, n - 1 do
  local b = 2 + i * 4
  if ARGV[b + 3] ~= '' then redis.call('HSET', KEYS[1], ARGV[b], ARGV[b + 3]) end
end
local m = 2 + n * 4
redis.call('HSET', KEYS[1], 'updatedAt', ARGV[m])
redis.call('HSETNX', KEYS[1], 'email', ARGV[m + 1])
if ARGV[m + 2] ~= '' then redis.call('HSET', KEYS[1], 'clerkId', ARGV[m + 2]) end
redis.call('SADD', KEYS[2], KEYS[1])
return 1
`;

type UpstashLike = Pick<Redis, "hmget" | "eval" | "smembers" | "pipeline">;

/** A reply of HMGET as a list of raw strings (the client is created with automaticDeserialization off). */
function hmgetList(raw: unknown, fields: readonly string[]): (string | null)[] {
  if (Array.isArray(raw)) return fields.map((_, i) => (raw[i] == null ? null : typeof raw[i] === "string" ? raw[i] : JSON.stringify(raw[i])));
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    return fields.map((f) => (o[f] == null ? null : typeof o[f] === "string" ? (o[f] as string) : JSON.stringify(o[f])));
  }
  return fields.map(() => null);
}

export function upstashUserState(redis: UpstashLike): UserStateRedis {
  return {
    hmget: async (key, fields) => hmgetList(await redis.hmget(key, ...fields), fields),
    hmgetMany: async (keys, fields) => {
      const out: (string | null)[][] = [];
      for (let i = 0; i < keys.length; i += 200) {
        const p = redis.pipeline();
        for (const k of keys.slice(i, i + 200)) p.hmget(k, ...fields);
        for (const r of await p.exec()) out.push(hmgetList(r, fields));
      }
      return out;
    },
    cas: async (key, changes, meta) =>
      Number(
        await redis.eval(CAS_SCRIPT, [key, PEOPLE_SET], [
          String(changes.length),
          ...changes.flatMap((c) => [c.field, c.expected === null ? "1" : "0", c.expected ?? "", c.next ?? ""]),
          meta.updatedAt,
          meta.email,
          meta.clerkId ?? "",
        ])
      ) === 1,
    smembers: async (set) => (await redis.smembers(set)).map(String),
  };
}

let override: { store: UserStateRedis | null } | null = null;
const adapters = new WeakMap<object, UserStateRedis>();

/** The Redis store, or null without Redis env (then Clerk metadata stays the store). */
export function userStateStore(env: Record<string, string | undefined> = process.env): UserStateRedis | null {
  if (override) return override.store;
  const redis = redisFromEnv(env, { raw: true });
  if (!redis) return null;
  let a = adapters.get(redis);
  if (!a) adapters.set(redis, (a = upstashUserState(redis)));
  return a;
}

/** For tests: a fake store (or null for "no Redis"); undefined goes back to the env. */
export function setUserStateStoreForTests(store: UserStateRedis | null | undefined): void {
  override = store === undefined ? null : { store };
}

// ---- people ----

type ClerkEmails = Parameters<typeof verifiedAccountEmail>[0];
/** The parts of a Clerk user used here (a full Clerk user fits). */
export type ClerkLike = ClerkEmails & { id: string; privateMetadata?: unknown };
/**
 * A person in Redis. `metadata`: their Clerk privateMetadata to migrate, or undefined for a person
 * read back from Redis (already there; nothing to copy).
 */
export type Person = { email: string; clerkId: string; metadata?: unknown };
type Owner = ClerkLike | Person;

const isPerson = (o: Owner): o is Person => "clerkId" in o;

/** The Redis person of a Clerk user, or null without a verified email (they stay on Clerk metadata). */
export function personOf(user: ClerkLike): Person | null {
  const email = verifiedAccountEmail(user);
  return email ? { email, clerkId: user.id, metadata: user.privateMetadata ?? {} } : null;
}

function asPerson(o: Owner): Person | null {
  return isPerson(o) ? o : personOf(o);
}

/** "redis" when this owner's state is in Redis now, else "clerk". */
export function stateBackend(o: Owner, store: UserStateRedis | null = userStateStore()): "redis" | "clerk" {
  return store && asPerson(o) ? "redis" : "clerk";
}

/** One field of a metadata object (own keys only), or undefined. */
export function metaField(meta: unknown, field: string): unknown {
  return meta && typeof meta === "object" && !Array.isArray(meta) && Object.hasOwn(meta, field) ? (meta as Record<string, unknown>)[field] : undefined;
}

function fromMeta(meta: unknown, fields: readonly StateField[]): StateValues {
  const out: StateValues = {};
  for (const f of fields) {
    const v = metaField(meta, f);
    if (v !== undefined && v !== null) out[f] = v;
  }
  return out;
}

function parseJson(raw: string | null): unknown {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function parseMigrated(raw: string | null): Record<string, string> {
  const v = parseJson(raw);
  const out: Record<string, string> = Object.create(null);
  if (v && typeof v === "object" && !Array.isArray(v)) for (const [k, t] of Object.entries(v)) if (typeof t === "string") out[k] = t;
  return out;
}

// ---- merging ----

const isPlainObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function setOwn(o: Record<string, unknown>, k: string, v: unknown): void {
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
}

/**
 * Clerk's metadata merge: objects merge key by key, `null` removes a key, anything else (arrays
 * too) replaces. Returns undefined when the patch removes the value itself.
 */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (patch === null) return undefined;
  if (!isPlainObject(patch)) return patch;
  const out: Record<string, unknown> = {};
  if (isPlainObject(target)) for (const [k, v] of Object.entries(target)) setOwn(out, k, v);
  for (const [k, v] of Object.entries(patch)) {
    const merged = v === null ? undefined : mergePatch(Object.hasOwn(out, k) ? out[k] : undefined, v);
    if (merged === undefined) delete out[k];
    else setOwn(out, k, merged);
  }
  return out;
}

/**
 * Merges `incoming` into `existing` without overwriting anything: keys `existing` lacks are added
 * (recursively); where both have a value, `existing` wins, except that with `unionArrays` two lists
 * are joined (payment sessions: a paid or refunded checkout is never dropped) and the later of two
 * `refundedAt` / `closedAt` times is kept (an imported recent refund or closure keeps its effect).
 */
const LATEST_WINS = new Set(["refundedAt", "closedAt"]);

/**
 * The conservative merge for one state field (migration and restore). A Telegram link is one
 * identity: when both sides hold links to different Telegram accounts, the existing one is kept
 * whole (memberships are never moved onto another account; the bot re-links on the next /start).
 */
export function mergeStateField(field: StateField, existing: unknown, incoming: unknown): unknown {
  if (field === "telegram" && isPlainObject(existing) && isPlainObject(incoming) && existing.id !== undefined && incoming.id !== undefined && existing.id !== incoming.id) {
    console.warn("[user-state] two different Telegram accounts for one person: kept the existing link");
    return existing;
  }
  return mergeConservative(existing, incoming, field === "zoomPayments");
}

function later(a: string, b: string): string {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(tb)) return a;
  if (Number.isNaN(ta)) return b;
  return tb > ta ? b : a;
}

export function mergeConservative(existing: unknown, incoming: unknown, unionArrays = false): unknown {
  if (existing === undefined || existing === null) return incoming;
  if (isPlainObject(existing) && isPlainObject(incoming)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(existing)) setOwn(out, k, v);
    for (const [k, v] of Object.entries(incoming)) {
      if (!Object.hasOwn(out, k)) setOwn(out, k, v);
      else if (unionArrays && LATEST_WINS.has(k) && typeof out[k] === "string" && typeof v === "string") setOwn(out, k, later(out[k] as string, v));
      else setOwn(out, k, mergeConservative(out[k], v, unionArrays));
    }
    return out;
  }
  if (unionArrays && Array.isArray(existing) && Array.isArray(incoming)) {
    const seen = new Set(existing.map((x) => JSON.stringify(x)));
    return [...existing, ...incoming.filter((x) => !seen.has(JSON.stringify(x)))];
  }
  return existing;
}

// ---- core (store passed in) ----

const UNCHANGED = Symbol("unchanged");
const CAS_TRIES = 8;

/**
 * Read-modify-write of one field under compare-and-set: `update` sees the current value and
 * returns the new one (or UNCHANGED); retried when another write got in between.
 */
async function updateField(
  store: UserStateRedis,
  key: string,
  person: Person,
  field: StateField,
  update: (current: unknown, raw: string | null) => unknown,
  firstRaw?: string | null
): Promise<{ before: unknown; after: unknown; changed: boolean }> {
  let raw = firstRaw === undefined ? ((await store.hmget(key, [field]))[0] ?? null) : firstRaw;
  for (let attempt = 0; attempt < CAS_TRIES; attempt++) {
    const before = parseJson(raw);
    const next = update(before, raw);
    if (next === UNCHANGED) return { before, after: before, changed: false };
    const nextRaw = JSON.stringify(next === undefined ? null : next);
    if (nextRaw === raw) return { before, after: before, changed: false };
    const meta = { email: person.email, updatedAt: new Date().toISOString(), ...(person.clerkId ? { clerkId: person.clerkId } : {}) };
    if (await store.cas(key, [{ field, expected: raw, next: nextRaw }], meta)) return { before, after: next === undefined ? null : next, changed: true };
    if (attempt > 1) await new Promise((r) => setTimeout(r, 20 + Math.random() * 80 * attempt));
    raw = (await store.hmget(key, [field]))[0] ?? null;
  }
  throw new Error(`user state ${field} could not be saved (concurrent updates)`);
}

/**
 * Copies this Clerk user's metadata into Redis once (see the file comment). `migratedRaw`: the
 * hash's `migrated` field as just read. True when the caller's snapshot is stale and must be
 * re-read (this request copied the metadata, or another request did after that read).
 */
async function ensureMigrated(store: UserStateRedis, key: string, person: Person, migratedRaw: string | null): Promise<boolean> {
  if (person.metadata === undefined || !person.clerkId) return false;
  const clerkId = person.clerkId;
  if (Object.hasOwn(parseMigrated(migratedRaw), clerkId)) return false;
  const values = fromMeta(person.metadata, STATE_FIELDS);
  // Nothing in Clerk: nothing to copy (and nothing to remember: the check is free on the next read).
  if (!Object.keys(values).length) return false;
  const fields = Object.keys(values) as StateField[];
  // One compare-and-set over the copied fields AND `migrated`: a migration that lost a race (another
  // request migrated, then the person changed something) sees `migrated` changed, re-reads, and
  // stops, so stale Clerk metadata is never replayed over newer state.
  for (let attempt = 0; attempt < CAS_TRIES; attempt++) {
    const raw = await store.hmget(key, [...fields, "migrated"]);
    const migRaw = raw[fields.length] ?? null;
    const done = parseMigrated(migRaw);
    // Another request migrated meanwhile: the caller's snapshot predates it, so it must re-read.
    if (Object.hasOwn(done, clerkId)) return true;
    const changes: CasChange[] = [];
    let merged = 0;
    fields.forEach((field, i) => {
      const cur = raw[i] ?? null;
      const next = JSON.stringify(mergeStateField(field, parseJson(cur), values[field]) ?? null);
      if (next !== cur) merged++;
      changes.push({ field, expected: cur, next: next !== cur ? next : null });
    });
    const entries = Object.entries(done).sort((x, y) => x[1].localeCompare(y[1])).slice(-19);
    changes.push({ field: "migrated", expected: migRaw, next: JSON.stringify(Object.fromEntries([...entries, [clerkId, new Date().toISOString()]])) });
    const meta = { email: person.email, updatedAt: new Date().toISOString(), clerkId };
    if (await store.cas(key, changes, meta)) {
      // Another Clerk account with the same email migrated before (shouldn't happen within one Clerk
      // application; another application's account is expected). Logged without the email.
      if (Object.keys(done).length && merged) console.warn(`[user-state] merged ${merged} field(s) of a second Clerk account into an existing person (nothing overwritten)`);
      return true;
    }
    if (attempt > 1) await new Promise((r) => setTimeout(r, 20 + Math.random() * 80 * attempt));
  }
  throw new Error("user state migration could not be saved (concurrent updates)");
}

/** The fields of one person from Redis, migrating their Clerk metadata first when needed. */
export async function readPersonState(store: UserStateRedis, person: Person, fields: readonly StateField[]): Promise<StateValues> {
  const key = personKey(person.email);
  let raw = await store.hmget(key, [...fields, "migrated"]);
  if (await ensureMigrated(store, key, person, raw[fields.length] ?? null)) raw = await store.hmget(key, [...fields, "migrated"]);
  const out: StateValues = {};
  fields.forEach((f, i) => {
    const v = parseJson(raw[i] ?? null);
    if (v !== undefined && v !== null) out[f] = v;
  });
  return out;
}

/**
 * Applies a Clerk-style patch to one field of a person (migrating first). `makePatch` gets the
 * stored value and returns the patch (null: nothing to change); it may run more than once.
 */
export async function patchPersonState(
  store: UserStateRedis,
  person: Person,
  field: StateField,
  makePatch: (stored: unknown) => unknown
): Promise<{ before: unknown; after: unknown }> {
  const key = personKey(person.email);
  const first = await store.hmget(key, [field, "migrated"]);
  let raw = first[0] ?? null;
  if (await ensureMigrated(store, key, person, first[1] ?? null)) raw = (await store.hmget(key, [field]))[0] ?? null;
  const r = await updateField(
    store,
    key,
    person,
    field,
    (cur) => {
      const patch = makePatch(cur);
      return patch === null || patch === undefined ? UNCHANGED : mergePatch(cur, patch);
    },
    raw
  );
  return { before: r.before, after: r.after };
}

/** `migratedClerkIds`: the Clerk accounts whose metadata is already in Redis (never copied again). */
export type ListedPerson = { key: string; email: string; clerkId: string | null; migratedClerkIds: string[]; values: StateValues };

/**
 * Records Clerk accounts as already migrated for a person (restore from a backup: their Clerk
 * metadata is older than the backup and must not be copied over it). Keeps existing entries.
 */
export async function markMigrated(store: UserStateRedis, email: string, clerkIds: readonly string[]): Promise<boolean> {
  const ids = clerkIds.filter((id) => typeof id === "string" && id.length > 0);
  if (!ids.length) return false;
  const person = { email: normalizeEmail(email) };
  const key = personKey(person.email);
  for (let attempt = 0; attempt < CAS_TRIES; attempt++) {
    const raw = (await store.hmget(key, ["migrated"]))[0] ?? null;
    const m = parseMigrated(raw);
    const missing = ids.filter((id) => !Object.hasOwn(m, id));
    if (!missing.length) return false;
    const at = new Date().toISOString();
    const next = Object.fromEntries([...Object.entries(m).sort((a, b) => a[1].localeCompare(b[1])).slice(-(20 - Math.min(missing.length, 20))), ...missing.slice(-20).map((id) => [id, at])]);
    if (await store.cas(key, [{ field: "migrated", expected: raw, next: JSON.stringify(next) }], { email: person.email, updatedAt: at })) return true;
  }
  throw new Error("user state migration marker could not be saved (concurrent updates)");
}

/** Everyone in PEOPLE_SET with the given fields (people without an email field are skipped). */
export async function listPeople(store: UserStateRedis, fields: readonly StateField[] = STATE_FIELDS): Promise<ListedPerson[]> {
  const keys = (await store.smembers(PEOPLE_SET)).filter((k) => k.startsWith("ap:user:")).sort();
  const rows = await store.hmgetMany(keys, ["email", "clerkId", "migrated", ...fields]);
  const out: ListedPerson[] = [];
  keys.forEach((key, i) => {
    const [email, clerkId, migrated, ...vals] = rows[i]!;
    if (!email) return;
    const migratedMap = parseMigrated(migrated ?? null);
    const latest = Object.entries(migratedMap).sort((a, b) => a[1].localeCompare(b[1])).pop()?.[0] ?? null;
    const values: StateValues = {};
    fields.forEach((f, j) => {
      const v = parseJson(vals[j] ?? null);
      if (v !== undefined && v !== null) values[f] = v;
    });
    out.push({ key, email, clerkId: clerkId || latest, migratedClerkIds: Object.keys(migratedMap).sort(), values });
  });
  return out;
}

/**
 * Migrates every Clerk user with state who isn't migrated yet (the daily backup and the reports
 * that list everyone run this first, so nobody who hasn't visited since the switch is missed).
 * Returns how many were migrated and the users without a verified email (still on Clerk metadata).
 */
export async function sweepClerkUsers(store: UserStateRedis, users: readonly ClerkLike[]): Promise<{ migrated: number; failed: number; clerkOnly: ClerkLike[] }> {
  const clerkOnly: ClerkLike[] = [];
  const todo: Person[] = [];
  for (const u of users) {
    if (!Object.keys(fromMeta(u.privateMetadata, STATE_FIELDS)).length) continue;
    const p = personOf(u);
    if (p) todo.push(p);
    else clerkOnly.push(u);
  }
  const keys = todo.map((p) => personKey(p.email));
  const rows = keys.length ? await store.hmgetMany(keys, ["migrated"]) : [];
  let migrated = 0;
  let failed = 0;
  for (let i = 0; i < todo.length; i++) {
    if (Object.hasOwn(parseMigrated(rows[i]![0] ?? null), todo[i]!.clerkId)) continue;
    try {
      if (await ensureMigrated(store, keys[i]!, todo[i]!, rows[i]![0] ?? null)) migrated++;
    } catch {
      failed++;
    }
  }
  return { migrated, failed, clerkOnly };
}

// ---- with Clerk (what the rest of the app calls) ----

const lastAlert = new Map<string, number>();

/** Alerts the owner about a Redis problem, at most once an hour per kind on this server. Never throws. */
export function alertUserState(kind: "read" | "write" | "payment" | "zoom mark" | "zoom closure" | "migration" | "backup", error: unknown, nowMs: number = Date.now()): void {
  const message = logErrorText(error);
  console.error(`[user-state] ${kind} failed: ${message}`);
  const last = lastAlert.get(kind);
  if (last !== undefined && nowMs - last < 3_600_000) return;
  lastAlert.set(kind, nowMs);
  const what = {
    read: "Pages fell back to the copy in Clerk (it may be out of date).",
    write: "A student's save (progress, self-test, Telegram or referral) failed; they saw an error and can try again.",
    // Which of these it was isn't known here, so it says both (lib/zoom-join.ts zoomAfterPaid).
    payment:
      "A payment or refund could not be recorded in the live Zoom state. For a refund, or a payment for a course with Zoom registration, Stripe retries the webhook. Any other payment and a credit enrollment are not retried: access to the course doesn't depend on this record.",
    // Saving it (a refund, closed access) or clearing it (the lesson page) failed: lib/zoom-join.ts.
    "zoom mark":
      "The note of which Zoom registrations the platform cancelled could not be saved or cleared. No student saw an error, and a cancellation in Zoom still goes ahead. If one of these students gets access back, you may have to approve them in Zoom once.",
    // An owner's change of someone's access (lib/zoom-join.ts recordZoomClosure).
    "zoom closure":
      "Someone's access was closed or given back in the admin, but the note of it in the live Zoom state could not be saved. The access change itself is saved, and no student saw an error. After a closure, their Zoom registration is still cancelled, but until the next deploy they could get a new link by opening the lesson. After access was given back, a course with Zoom registration may go on showing them no link: close their access and give it back once more.",
    migration:
      "A list of all students (for self-test results or Telegram) could not copy the state of some accounts from Clerk to Redis, so it may lack them. No student saw an error and nothing was lost: the next such list or the daily backup tries again.",
    backup: "The daily backup of student state to the users repositories did not complete.",
  }[kind];
  void sendAlert({ title: `Student state (Redis): ${kind} failed`, details: { "What happened": what, Error: message } }).catch(() => undefined);
}

/** For tests. */
export function resetUserStateAlerts(): void {
  lastAlert.clear();
}

export type StateDeps = {
  store?: UserStateRedis | null;
  /** The Clerk metadata update (default: the Clerk backend API). */
  updateClerk?: (userId: string, privateMetadata: Record<string, unknown>) => Promise<void>;
};

const defaultUpdateClerk = async (userId: string, privateMetadata: Record<string, unknown>) => {
  await (await clerkClient()).users.updateUserMetadata(userId, { privateMetadata });
};

/**
 * The fields of this user's state. In Redis when configured and the user has a verified email;
 * otherwise (or when Redis fails, unless `strict`) from the Clerk user's privateMetadata.
 */
export async function readState(owner: Owner, fields: readonly StateField[], opts: { strict?: boolean } & StateDeps = {}): Promise<StateValues> {
  const store = opts.store === undefined ? userStateStore() : opts.store;
  const person = asPerson(owner);
  if (!store || !person) return isPerson(owner) ? {} : fromMeta(owner.privateMetadata, fields);
  try {
    return await readPersonState(store, person, fields);
  } catch (e) {
    alertUserState("read", e);
    if (opts.strict) throw e;
    return isPerson(owner) ? {} : fromMeta(owner.privateMetadata, fields);
  }
}

/**
 * Applies a Clerk-style patch (deep merge; null removes a key) to one field. `makePatch` gets the
 * stored value; null means nothing to change. Returns the value before and after. Throws when it
 * can't be saved (after alerting, in Redis; `alert: false` for a save nobody would miss).
 */
export async function patchState(
  owner: Owner,
  field: StateField,
  makePatch: (stored: unknown) => unknown,
  opts: { alert?: "write" | "payment" | "zoom mark" | "zoom closure" | false } & StateDeps = {}
): Promise<{ before: unknown; after: unknown }> {
  const store = opts.store === undefined ? userStateStore() : opts.store;
  const person = asPerson(owner);
  if (!store || !person) {
    if (isPerson(owner)) throw new Error("user state: no Redis for a person without a Clerk user");
    const before = metaField(owner.privateMetadata, field);
    const patch = makePatch(before);
    if (patch === null || patch === undefined) return { before, after: before };
    await (opts.updateClerk ?? defaultUpdateClerk)(owner.id, { [field]: patch });
    return { before, after: mergePatch(before, patch) ?? null };
  }
  try {
    return await patchPersonState(store, person, field, makePatch);
  } catch (e) {
    if (opts.alert !== false) alertUserState(opts.alert ?? "write", e);
    throw e;
  }
}

/** Every Clerk user (pages of 500, newest first), up to `max`. */
export async function allClerkUsers(max = 5000): Promise<ClerkLike[]> {
  const clerk = await clerkClient();
  const out: ClerkLike[] = [];
  for (let offset = 0; offset < max; offset += 500) {
    const page = await clerk.users.getUserList({ limit: 500, offset, orderBy: "-created_at" });
    out.push(...page.data);
    if (page.data.length < 500) break;
  }
  return out;
}

/** One person's saved state in Clerk by the verified email of their account, for a site without Redis. {} without an account. */
export async function clerkStateOf(email: string, fields: readonly StateField[]): Promise<StateValues> {
  const { data } = await (await clerkClient()).users.getUserList({ emailAddress: [normalizeEmail(email)], limit: 10 });
  const user = data.find((u) => normalizeEmail(verifiedAccountEmail(u) ?? "") === normalizeEmail(email));
  return user ? fromMeta(user.privateMetadata, fields) : {};
}

/**
 * Everyone's state for a report: the Redis people (after migrating every Clerk user not yet in) plus
 * Clerk-only users (no verified email). Without Redis: every Clerk user's metadata, as before.
 * `clerkId` is null for a person Redis has no Clerk user id for.
 */
export async function everyonesState(
  fields: readonly StateField[],
  opts: { max?: number; store?: UserStateRedis | null; users?: () => Promise<ClerkLike[]> } = {}
): Promise<{ clerkId: string | null; key: string | null; email: string | null; values: StateValues }[]> {
  const store = opts.store === undefined ? userStateStore() : opts.store;
  const users = await (opts.users ?? (() => allClerkUsers(opts.max)))();
  if (!store) return users.map((u) => ({ clerkId: u.id, key: null, email: verifiedAccountEmail(u) ?? null, values: fromMeta(u.privateMetadata, fields) }));
  const swept = await sweepClerkUsers(store, users);
  if (swept.failed) alertUserState("migration", new Error(`${swept.failed} account(s) could not be migrated`));
  const people = await listPeople(store, fields);
  return [
    ...people.map((p) => ({ clerkId: p.clerkId, key: p.key, email: p.email, values: p.values })),
    ...swept.clerkOnly.map((u) => ({ clerkId: u.id, key: null, email: null, values: fromMeta(u.privateMetadata, fields) })),
  ].slice(0, opts.max ?? 5000);
}
