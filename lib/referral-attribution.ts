/**
 * Referral attribution (#24), edge-safe (no Node APIs: middleware imports it).
 *
 * A click on `/p/<course>?ref=<code>` is kept per course with its first and last time. A click on a
 * course's sales page, `/s/<site>[/<page>]?ref=<code>&c=<course>`, is kept under the key
 * `<site>/<page>:<course>`, signed like any click, so the course it was made for is fixed at the
 * click. When clicks are read it counts only while that page is still exactly that course's sales
 * page, open to anyone (lib/referral-sales-page.ts); otherwise it is dropped. The browser
 * keeps the codes in a cookie until the visitor signs in; then they move into the person's stored
 * `referrals` (lib/user-state.ts: Upstash Redis, or Clerk privateMetadata without it) with the
 * referrer's verified user id instead of the code
 * (lib/referral-profile.ts). Which click counts (first or last) and for how long is a setting
 * (config/referrals.yaml); that choice is made at checkout, so both are kept.
 */
import { isSafeSlug } from "@/lib/slug";

export const REF_COOKIE = "cp_ref";
/** Long enough for any window; the window itself is checked against each click's time. */
export const REF_COOKIE_MAX_AGE = 365 * 24 * 3600;
export const VISITOR_COOKIE = "cp_vid";
/** The shape of a code, checkable without the secret: `<userId>.<16 chars>`. */
export const REF_CODE_RE = /^user_[A-Za-z0-9]{10,64}\.[A-Za-z0-9_-]{16}$/;
/** Courses kept in the cookie (the most recently clicked). */
const MAX_COURSES = 4;

/** A click: the referral code, its time, and our signature over course, code and time. */
export type Touch = { code: string; at: number; sig: string };
/**
 * One course's clicks in the cookie; `at` in seconds since the epoch. `offering` is the course slug,
 * or a sales page key (salesPageKey) for clicks on a course's sales page, checked on the server.
 */
export type CookieEntry = { offering: string; first: Touch; last: Touch };

/**
 * The cookie key of a click on a course's sales page: `<site>/<page>:<course>` (never a course slug:
 * those have no "/"). The course is part of the signed key: a click counts only for it.
 */
export function salesPageKey(site: string, page: string, offering: string): string {
  return `${site}/${page}:${offering}`;
}

/** The site, page and course of a sales page key, or null for anything else (a course slug, a bad key). */
export function parseSalesPageKey(key: string): { site: string; page: string; offering: string } | null {
  const m = /^([^/:]+)\/([^/:]+):([^/:]+)$/.exec(key);
  return m && isSafeSlug(m[1]!) && isSafeSlug(m[2]!) && isSafeSlug(m[3]!) ? { site: m[1]!, page: m[2]!, offering: m[3]! } : null;
}

/** A key clicks may be kept under: a course slug or a site page key. */
function isClickKey(key: string): boolean {
  return isSafeSlug(key) || parseSalesPageKey(key) !== null;
}

const SIG_RE = /^[A-Za-z0-9_-]{16}$/;
const touchOk = (t: Touch) => REF_CODE_RE.test(t.code) && Number.isSafeInteger(t.at) && t.at > 0 && SIG_RE.test(t.sig);

/** The key referral codes and clicks are signed with (Node and edge). */
export function referralSecret(env: Record<string, string | undefined> = process.env): string | null {
  const own = env.REFERRAL_SECRET?.trim();
  if (own) return `own:${own}`;
  const clerk = env.CLERK_SECRET_KEY?.trim();
  return clerk ? `clerk:${clerk}` : null;
}

/**
 * Signs a click (course, code, time) so its time can't be backdated in the cookie: the cookie is in
 * the visitor's hands, and the time decides the window, first-click order and new-account checks.
 * Web Crypto, so the middleware (edge) and the server compute the same value.
 */
export async function touchSig(secret: string, offering: string, code: string, at: number): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(`course-platform referral click v1:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${offering}|${code}|${at}`)));
  let bin = "";
  for (const b of mac) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "").slice(0, 16);
}

export async function signedTouch(secret: string, offering: string, code: string, at: number): Promise<Touch> {
  return { code, at, sig: await touchSig(secret, offering, code, at) };
}

export async function touchValid(secret: string, offering: string, t: Touch): Promise<boolean> {
  const want = await touchSig(secret, offering, t.code, t.at);
  let diff = want.length ^ t.sig.length;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ (t.sig.charCodeAt(i) || 0);
  return diff === 0;
}

/** `<course>~<code>~<at>~<sig>~<code>~<at>~<sig>` per course, joined by `!`. Anything malformed is dropped. */
export function parseRefCookie(value: string | undefined): CookieEntry[] {
  if (!value) return [];
  const out: CookieEntry[] = [];
  for (const part of value.split("!").slice(0, MAX_COURSES)) {
    const [offering, c1, a1, s1, c2, a2, s2] = part.split("~");
    if (!offering || !isClickKey(offering) || out.some((e) => e.offering === offering)) continue;
    const first = { code: c1 ?? "", at: Number(a1), sig: s1 ?? "" };
    const last = { code: c2 ?? "", at: Number(a2), sig: s2 ?? "" };
    if (touchOk(first) && touchOk(last)) out.push({ offering, first, last });
  }
  return out;
}

export function serializeRefCookie(entries: readonly CookieEntry[]): string {
  return entries.map((e) => [e.offering, e.first.code, e.first.at, e.first.sig, e.last.code, e.last.at, e.last.sig].join("~")).join("!");
}

/** The cookie after a (signed) click: the first click on a course is kept, the last one replaced. */
export function withClick(entries: readonly CookieEntry[], offering: string, touch: Touch): CookieEntry[] {
  if (!isClickKey(offering) || !touchOk(touch)) return [...entries];
  const prev = entries.find((e) => e.offering === offering);
  const entry: CookieEntry = { offering, first: prev?.first ?? touch, last: touch };
  return [entry, ...entries.filter((e) => e.offering !== offering)].slice(0, MAX_COURSES);
}

/** The course of a `/p/<course>` path (the landing page only), or null. */
export function landingOffering(pathname: string): string | null {
  const m = /^\/p\/([^/]+)\/?$/.exec(pathname);
  return m && isSafeSlug(m[1]!) ? m[1]! : null;
}

/**
 * The key a referral click on this path is kept under: the course of `/p/<course>`, or, on a site
 * page (`/s/<site>`, its home page `index`, or `/s/<site>/<page>`) with the course it is for
 * (`c=<course>`), the sales page key. Null for anything else, also a site page without `c`.
 */
export function referralLandingKey(pathname: string, course?: string | null): string | null {
  const own = landingOffering(pathname);
  if (own) return own;
  const m = /^\/s\/([^/]+)(?:\/([^/]+))?\/?$/.exec(pathname);
  if (!m || !course) return null;
  const site = m[1]!;
  const page = m[2] ?? "index";
  return isSafeSlug(site) && isSafeSlug(page) && isSafeSlug(course) ? salesPageKey(site, page, course) : null;
}

/** In the profile: the referrer's user id instead of the code. */
export type ProfileTouch = { referrer: string; at: number };
export type ProfileEntry = { first: ProfileTouch; last: ProfileTouch };

const USER_ID = /^user_[A-Za-z0-9]{10,64}$/;

/** The stored `referrals` of a state or metadata object (`{ referrals }`), validated (prototype-safe). */
export function profileReferrals(meta: unknown): Record<string, ProfileEntry> {
  const out: Record<string, ProfileEntry> = Object.create(null);
  const raw = meta && typeof meta === "object" ? (meta as Record<string, unknown>).referrals : undefined;
  if (!raw || typeof raw !== "object") return out;
  for (const [offering, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isSafeSlug(offering) || !v || typeof v !== "object") continue;
    const t = (x: unknown): ProfileTouch | null => {
      const o = x as { referrer?: unknown; at?: unknown } | null;
      return o && typeof o.referrer === "string" && USER_ID.test(o.referrer) && Number.isSafeInteger(o.at) && (o.at as number) > 0
        ? { referrer: o.referrer, at: o.at as number }
        : null;
    };
    const first = t((v as Record<string, unknown>).first);
    const last = t((v as Record<string, unknown>).last);
    if (first && last) out[offering] = { first, last };
  }
  return out;
}

/** The profile entry after adding clicks from a browser: the earliest first, the latest last. */
export function mergeProfileEntry(prev: ProfileEntry | undefined, add: ProfileEntry): ProfileEntry {
  if (!prev) return add;
  return {
    first: add.first.at < prev.first.at ? add.first : prev.first,
    last: add.last.at > prev.last.at ? add.last : prev.last,
  };
}

/** Courses kept in a profile. Without Redis they share Clerk's 8 KB of metadata with the rest. */
export const MAX_PROFILE_COURSES = 40;

/**
 * What a browser's clicks (`adds`) change in the stored ones (`have`), as a patch: null removes a
 * course. The browser's courses always get in. When that makes more than MAX_PROFILE_COURSES, the
 * others make room: first those no purchase can count any more (older than any window, or not a
 * course that takes clicks), then the ones clicked longest ago. Empty when nothing changes, so
 * stored clicks are only ever trimmed by a new one.
 */
export function profilePatch(
  have: Record<string, ProfileEntry>,
  adds: Record<string, ProfileEntry>,
  takesClicks: (offering: string) => boolean,
  nowMs: number = Date.now()
): Record<string, ProfileEntry | null> {
  const patch: Record<string, ProfileEntry | null> = {};
  for (const [offering, add] of Object.entries(adds)) {
    const prev = Object.hasOwn(have, offering) ? have[offering] : undefined;
    const want = mergeProfileEntry(prev, add);
    if (JSON.stringify(want) !== JSON.stringify(prev)) patch[offering] = want;
  }
  const others = Object.entries(have).filter(([offering]) => !Object.hasOwn(adds, offering));
  const room = Math.max(0, MAX_PROFILE_COURSES - Object.keys(adds).length);
  if (!Object.keys(patch).length || others.length <= room) return patch;
  others
    .map(([offering, e]) => ({ offering, at: e.last.at, live: nowMs - e.last.at * 1000 <= REF_COOKIE_MAX_AGE * 1000 && takesClicks(offering) }))
    .sort((a, b) => Number(b.live) - Number(a.live) || b.at - a.at)
    .slice(room)
    .forEach(({ offering }) => (patch[offering] = null));
  return patch;
}

export type Attribution = "first" | "last";

/** The click that counts for a purchase now, or null when none is inside the window. */
export function countingTouch(entry: ProfileEntry | undefined, attribution: Attribution, windowDays: number, nowMs: number): ProfileTouch | null {
  if (!entry) return null;
  const inWindow = (t: ProfileTouch) => nowMs - t.at * 1000 <= windowDays * 86_400_000 && t.at * 1000 <= nowMs + 300_000;
  if (attribution === "last") return inWindow(entry.last) ? entry.last : null;
  // First click wins while it's inside the window; once it's too old, the latest one may still count.
  if (inWindow(entry.first)) return entry.first;
  return inWindow(entry.last) ? entry.last : null;
}

/** Link previews and crawlers: not people clicking. */
export function isBot(userAgent: string | null | undefined): boolean {
  if (!userAgent) return true;
  return /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|discord|skype|embedly|vkshare|headless|lighthouse|curl|wget|python-requests|axios/i.test(
    userAgent
  );
}

/** The referring site's host for the "where clicks come from" report: hostname only, or "direct". */
export function sourceHost(referer: string | null | undefined, ownHost: string): string {
  if (!referer) return "direct";
  try {
    const h = new URL(referer).hostname.toLowerCase().replace(/^www\./, "");
    if (!h || h.length > 100 || !/^[a-z0-9.-]+$/.test(h)) return "other";
    return h === ownHost.toLowerCase().replace(/^www\./, "") ? "direct" : h;
  } catch {
    return "other";
  }
}
