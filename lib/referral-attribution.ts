/**
 * Referral attribution (#24), edge-safe (no Node APIs: middleware imports it).
 *
 * A click on `/p/<course>?ref=<code>` is kept per course with its first and last time. The browser
 * keeps the codes in a cookie until the visitor signs in; then they move into the Clerk profile
 * (`privateMetadata.referrals`) with the referrer's verified user id instead of the code
 * (lib/referral-profile.ts). Which click counts (first or last) and for how long is a setting
 * (config/referrals.yaml); that choice is made at checkout, so both are kept.
 */
export const REF_COOKIE = "cp_ref";
/** Long enough for any window; the window itself is checked against each click's time. */
export const REF_COOKIE_MAX_AGE = 365 * 24 * 3600;
export const VISITOR_COOKIE = "cp_vid";
/** The shape of a code, checkable without the secret: `<userId>.<16 chars>`. */
export const REF_CODE_RE = /^user_[A-Za-z0-9]{10,64}\.[A-Za-z0-9_-]{16}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
/** Courses kept in the cookie (the most recently clicked). */
const MAX_COURSES = 4;

export type Touch = { code: string; at: number };
/** One course's clicks in the cookie; `at` in seconds since the epoch. */
export type CookieEntry = { offering: string; first: Touch; last: Touch };

const touchOk = (t: Touch) => REF_CODE_RE.test(t.code) && Number.isSafeInteger(t.at) && t.at > 0;

/** `<course>~<code>~<at>~<code>~<at>` per course, joined by `!`. Anything malformed is dropped. */
export function parseRefCookie(value: string | undefined): CookieEntry[] {
  if (!value) return [];
  const out: CookieEntry[] = [];
  for (const part of value.split("!").slice(0, MAX_COURSES)) {
    const [offering, c1, a1, c2, a2] = part.split("~");
    if (!offering || !SLUG_RE.test(offering) || out.some((e) => e.offering === offering)) continue;
    const first = { code: c1 ?? "", at: Number(a1) };
    const last = { code: c2 ?? "", at: Number(a2) };
    if (touchOk(first) && touchOk(last)) out.push({ offering, first, last });
  }
  return out;
}

export function serializeRefCookie(entries: readonly CookieEntry[]): string {
  return entries.map((e) => [e.offering, e.first.code, e.first.at, e.last.code, e.last.at].join("~")).join("!");
}

/** The cookie after a click: the first click on a course is kept, the last one replaced. */
export function withClick(entries: readonly CookieEntry[], offering: string, code: string, atSec: number): CookieEntry[] {
  if (!SLUG_RE.test(offering) || !REF_CODE_RE.test(code)) return [...entries];
  const prev = entries.find((e) => e.offering === offering);
  const entry: CookieEntry = { offering, first: prev?.first ?? { code, at: atSec }, last: { code, at: atSec } };
  return [entry, ...entries.filter((e) => e.offering !== offering)].slice(0, MAX_COURSES);
}

/** The course of a `/p/<course>` path (the landing page only), or null. */
export function landingOffering(pathname: string): string | null {
  const m = /^\/p\/([^/]+)\/?$/.exec(pathname);
  return m && SLUG_RE.test(m[1]!) ? m[1]! : null;
}

/** In the profile: the referrer's user id instead of the code. */
export type ProfileTouch = { referrer: string; at: number };
export type ProfileEntry = { first: ProfileTouch; last: ProfileTouch };

const USER_ID = /^user_[A-Za-z0-9]{10,64}$/;

/** `privateMetadata.referrals`, validated (prototype-safe). */
export function profileReferrals(meta: unknown): Record<string, ProfileEntry> {
  const out: Record<string, ProfileEntry> = Object.create(null);
  const raw = meta && typeof meta === "object" ? (meta as Record<string, unknown>).referrals : undefined;
  if (!raw || typeof raw !== "object") return out;
  for (const [offering, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!SLUG_RE.test(offering) || !v || typeof v !== "object") continue;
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
