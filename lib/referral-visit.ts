/**
 * Referral link visits (#24), called from pages: counts a click on `/p/<course>?ref=<code>` (or on
 * the course's sales page, `/s/<site>[/<page>]?ref=<code>`, lib/referral-sales-page.ts) and
 * moves the browser's clicks into the signed-in visitor's profile. Server-only; work runs after the
 * response (next/server `after`), and nothing here can break the page.
 */
import { after } from "next/server";
import { cookies, headers } from "next/headers";
import { clerkClient, currentUser } from "@clerk/nextjs/server";
import { isBot, parseRefCookie, REF_CODE_RE, REF_COOKIE, referralSecret, salesPageKey, serializeRefCookie, signedTouch, sourceHost, withClick } from "@/lib/referral-attribution";
import { salesPageClickCounts } from "@/lib/referral-sales-page";
import { isSafeSlug } from "@/lib/slug";
import { verifyReferralCode } from "@/lib/referrals";
import { syncReferralProfile } from "@/lib/referral-profile";
import { recordClick, statsStore } from "@/lib/referral-stats";

/**
 * On a course landing page: count this click and, when signed in, keep it in the profile.
 * `cookieKey`: what the middleware kept the click under (the course, or the sales page's key).
 */
export async function trackReferralVisit(offering: string, refParam: unknown, cookieKey: string = offering): Promise<void> {
  try {
    const code = typeof refParam === "string" && REF_CODE_RE.test(refParam) ? refParam : null;
    const h = await headers();
    const jar = await cookies();
    // The middleware's cookie update reaches the browser with this response: add this click here.
    const secret = referralSecret();
    const now = Math.floor(Date.now() / 1000);
    const cookieValue =
      code && secret
        ? serializeRefCookie(withClick(parseRefCookie(jar.get(REF_COOKIE)?.value), cookieKey, await signedTouch(secret, cookieKey, code, now)))
        : jar.get(REF_COOKIE)?.value;
    const referrer = code ? verifyReferralCode(secret, code) : null;
    const visitor = h.get("x-cp-visitor");
    const source = sourceHost(h.get("referer"), h.get("host") ?? "");
    const human = !isBot(h.get("user-agent"));
    // Request APIs can't be used inside `after` in a page: read the user now (only with clicks).
    const user = cookieValue ? await currentUser().catch(() => null) : null;
    const clerk = user ? await clerkClient() : undefined;
    after(async () => {
      try {
        if (user) await syncReferralProfile(user, cookieValue, clerk);
        const store = statsStore();
        if (store && referrer && human && user?.id !== referrer) await recordClick(store, offering, referrer, visitor, source);
      } catch (e) {
        console.error(`[referrals] visit: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
  } catch {
    // Outside a request (tests, static render): nothing to track.
  }
}

/**
 * On a site page (`/s/<site>[/<page>]?ref=<code>&c=<course>`): the same as on `/p/<course>`, when
 * this page is that course's sales page and open to anyone (salesPageClickCounts). Otherwise the
 * `ref` counts for nothing (and the click the middleware kept is dropped when clicks are read).
 */
export async function trackSalesPageReferralVisit(site: string, page: string, refParam: unknown, courseParam: unknown): Promise<void> {
  try {
    if (typeof refParam !== "string" || !REF_CODE_RE.test(refParam) || typeof courseParam !== "string" || !isSafeSlug(courseParam)) return;
    if (salesPageClickCounts(site, page, courseParam)) await trackReferralVisit(courseParam, refParam, salesPageKey(site, page, courseParam));
  } catch {
    // Referrals must never break a page.
  }
}

/** Anywhere a signed-in user lands (dashboard): move clicks from the browser into the profile. */
export async function syncReferralsFromCookie(): Promise<void> {
  try {
    const value = (await cookies()).get(REF_COOKIE)?.value;
    if (!value || !parseRefCookie(value).length) return;
    const user = await currentUser().catch(() => null);
    if (!user) return;
    const clerk = await clerkClient();
    after(() => syncReferralProfile(user, value, clerk).then(() => undefined));
  } catch {
    // nothing to do
  }
}
