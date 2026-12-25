/**
 * Server side of referral links (#24): settings, who may share, moving clicks from the browser into
 * the profile, and the referrer credited at checkout. Server-only.
 */
import yaml from "yaml";
import { clerkClient } from "@clerk/nextjs/server";
import { customerConfigFiles, customerOfOffering, readContentFile } from "@/lib/content-roots";
import { loadAllEnrollmentRecords, loadHouseholdEvents } from "@/lib/enrollment-records";
import { logErrorText } from "@/lib/log-error";
import { loadManualStudentsForCustomer, normalizeEmail } from "@/lib/students";
import { referralCredit, verifyReferralCode } from "@/lib/referrals";
import { paymentEmails, referralHouseholds, sameHousehold } from "@/lib/referral-household";
import { accountEmails, verifiedAccountEmail } from "@/lib/verified-email";
import { patchState, readState, stateBackend, type ClerkLike } from "@/lib/user-state";
import {
  countingTouch,
  mergeProfileEntry,
  parseRefCookie,
  profilePatch,
  profileReferrals,
  referralSecret,
  touchValid,
  type ProfileEntry,
  type ProfileTouch,
  type Touch,
} from "@/lib/referral-attribution";
import {
  buyerEligible,
  maySharePolicy,
  mergeReferralSettings,
  rulesFor,
  rewardsFor,
  parseReferralSettingsFile,
  type ReferralSettings,
} from "@/lib/referral-settings";
import { recordSignup, statsStore } from "@/lib/referral-stats";
import { rateAt, REFERRAL_DISCOUNT_ID } from "@/lib/referral-rewards";
import type { DiscountRule } from "@/lib/discounts";
import { groupsForEmail, loadDiscountsForCustomer } from "@/lib/discounts-load";
import { offeringForClickKey, offeringTakesClicks } from "@/lib/referral-sales-page";

export function loadReferralSettings(customer: string): ReferralSettings {
  return mergeReferralSettings(customerConfigFiles(customer, "referrals.yaml").map((f) => parseReferralSettingsFile(yaml.parse(readContentFile(f)))));
}

export type PersonCourses = {
  /** Paid, not refunded and with no open dispute, or a students.yaml row, for this course. */
  enrolledThis: boolean;
  /** The same, for any course of this customer. */
  enrolledAny: boolean;
  /** Ever bought this course (refunded too) or had a students.yaml row for it. */
  hadThisCourse: boolean;
};

export function personCourses(customer: string, offering: string, person: { email: string | null; userId: string | null }): PersonCourses {
  const e = person.email ? normalizeEmail(person.email) : null;
  const rows = e ? loadManualStudentsForCustomer(customer).students.filter((s) => normalizeEmail(s.email) === e) : [];
  const records = loadAllEnrollmentRecords(customer).filter((r) => (e && normalizeEmail(r.email) === e) || (person.userId && r.userId === person.userId));
  const manualThis = rows.some((s) => s.offerings.includes(offering));
  return {
    enrolledThis: manualThis || records.some((r) => r.offering === offering && !r.refund && !r.dispute),
    enrolledAny: rows.some((s) => s.offerings.length > 0) || records.some((r) => !r.refund && !r.dispute),
    hadThisCourse: manualThis || records.some((r) => r.offering === offering),
  };
}

/** Whether this email is in any of these groups of config/discounts.yaml (loaded only when needed). */
export function inAnyDiscountGroup(customer: string, email: string | null, groups: readonly string[]): boolean {
  if (!email || groups.length === 0) return false;
  const mine = groupsForEmail(customer, email, loadDiscountsForCustomer(customer));
  return groups.some((g) => mine.has(g));
}

/** Whether this user's link counts for this course now. */
export function mayShare(customer: string, offering: string, person: { email: string | null; userId: string }, settings = loadReferralSettings(customer)): boolean {
  return maySharePolicy(settings, rulesFor(settings, offering), {
    email: person.email,
    ...personCourses(customer, offering, person),
    inShareGroup: inAnyDiscountGroup(customer, person.email, settings.shareGroups),
  });
}

/** referrerMayShare's answers on this server, for a few minutes: a burst of clicks asks once. */
const SHARE_CACHE_MS = 10 * 60_000;
const MAX_SHARE_CACHE = 5_000;
const shareCache = new Map<string, { atMs: number; ok: boolean }>();

/** For tests. */
export function clearShareCache(): void {
  shareCache.clear();
}

/**
 * mayShare for a referrer known only by user id (whether to count a click on their link). Reads
 * their account from Clerk, so call it after the response, never while a page renders. False for a
 * deleted account; throws when Clerk can't be reached (not remembered).
 */
export async function referrerMayShare(
  offering: string,
  referrer: string,
  clerk: Awaited<ReturnType<typeof clerkClient>>,
  nowMs: number = Date.now()
): Promise<boolean> {
  const key = `${offering}:${referrer}`;
  const hit = shareCache.get(key);
  if (hit && nowMs - hit.atMs < SHARE_CACHE_MS) return hit.ok;
  const customer = customerOfOffering(offering);
  if (!customer) return false;
  const user = await clerk.users.getUser(referrer).catch((e: unknown) => {
    if ((e as { status?: unknown } | null)?.status === 404) return null;
    throw e;
  });
  const ok = user !== null && mayShare(customer, offering, { email: verifiedAccountEmail(user) ?? null, userId: referrer });
  if (shareCache.size >= MAX_SHARE_CACHE) shareCache.clear(); // only a cache: forgetting is safe
  shareCache.set(key, { atMs: nowMs, ok });
  return ok;
}

/** A Clerk user (its verified email keys the profile in Redis, lib/user-state.ts). */
type ClerkUserLike = ClerkLike & { createdAt: number };

/**
 * The browser's clicks that may go into this user's profile: each signed by us, our code, not their
 * own link, for a course that takes clicks (offeringTakesClicks). A click on a course's sales page
 * counts for the course its link named (merged with that course's `/p` clicks), only while that page
 * is still its sales page, open to anyone; else it's dropped.
 */
async function cookieClicks(userId: string, cookieValue: string | undefined): Promise<Record<string, ProfileEntry>> {
  const entries = parseRefCookie(cookieValue);
  const secret = referralSecret();
  const adds: Record<string, ProfileEntry> = Object.create(null);
  if (!entries.length || !secret) return adds;
  const valid = async (key: string, t: Touch): Promise<ProfileTouch | null> => {
    const referrer = verifyReferralCode(secret, t.code);
    return referrer && referrer !== userId && (await touchValid(secret, key, t)) ? { referrer, at: t.at } : null;
  };
  for (const e of entries) {
    const offering = offeringForClickKey(e.offering);
    if (!offering) continue;
    const first = await valid(e.offering, e.first);
    const last = e.last === e.first ? first : await valid(e.offering, e.last);
    if (!first && !last) continue;
    const add = { first: (first ?? last)!, last: (last ?? first)! };
    adds[offering] = Object.hasOwn(adds, offering) ? mergeProfileEntry(adds[offering], add) : add;
  }
  return adds;
}

/** The profile's clicks with the browser's merged in, without writing anything (for showing a price). */
export async function referralsWithCookie(user: ClerkUserLike, cookieValue: string | undefined): Promise<Record<string, ProfileEntry>> {
  const out: Record<string, ProfileEntry> = Object.create(null);
  const current = profileReferrals(await readState(user, ["referrals"]));
  for (const [o, e] of Object.entries(current)) out[o] = e;
  for (const [o, add] of Object.entries(await cookieClicks(user.id, cookieValue))) out[o] = mergeProfileEntry(Object.hasOwn(out, o) ? out[o] : undefined, add);
  return out;
}

/**
 * Moves referral clicks from the browser cookie into the signed-in user's profile (bad codes and
 * self-referrals dropped), and counts a sign-up for a referrer the first time a course's click
 * reaches an account created after it. Writes only when something changed. Returns the profile's
 * clicks. Never throws (referrals must not break a page).
 */
export async function syncReferralProfile(
  user: ClerkUserLike,
  cookieValue: string | undefined,
  /** Pass one made before `after()`: request APIs aren't available there. */
  client?: Awaited<ReturnType<typeof clerkClient>>
): Promise<Record<string, ProfileEntry>> {
  const adds = await cookieClicks(user.id, cookieValue);
  // Never throws: a Redis read error falls back to the Clerk copy.
  const current = profileReferrals(await readState(user, ["referrals"]));
  // What our clicks change, against a given copy of the profile (at most MAX_PROFILE_COURSES stay).
  const needed = (have: Record<string, ProfileEntry>) => profilePatch(have, adds, offeringTakesClicks);
  if (!Object.keys(needed(current)).length) return current;
  try {
    let before: Record<string, ProfileEntry>;
    let stored: Record<string, ProfileEntry>;
    if (stateBackend(user) === "redis") {
      // One compare-and-set merge against what is stored (lib/user-state.ts).
      const r = await patchState(user, "referrals", (have) => {
        const pending = needed(profileReferrals({ referrals: have }));
        return Object.keys(pending).length ? pending : null;
      });
      before = profileReferrals({ referrals: r.before });
      stored = profileReferrals({ referrals: r.after });
    } else ({ before, stored } = await syncInClerk(user.id, needed, client));
    // A sign-up from a link: the first click reaching an account created after it.
    const store = statsStore();
    if (store) {
      const signups = Object.entries(adds).flatMap(([offering]) => {
        const entry = Object.hasOwn(stored, offering) ? stored[offering]! : null;
        return !Object.hasOwn(before, offering) && entry && user.createdAt >= entry.first.at * 1000 ? [recordSignup(store, offering, entry.first.referrer, user.id)] : [];
      });
      await Promise.all(signups).catch(() => undefined);
    }
    return stored;
  } catch (e) {
    console.error(`[referrals] profile update failed: ${logErrorText(e)}`);
    return current;
  }
}

/** Without Redis: the clicks into Clerk privateMetadata.referrals (read back until they hold). */
async function syncInClerk(
  userId: string,
  needed: (have: Record<string, ProfileEntry>) => Record<string, ProfileEntry | null>,
  client: Awaited<ReturnType<typeof clerkClient>> | undefined
): Promise<{ before: Record<string, ProfileEntry>; stored: Record<string, ProfileEntry> }> {
  const clerk = client ?? (await clerkClient());
  // The copy the page has may be stale (another tab may have just synced): merge against a fresh
  // read, write, and read back until the stored entries hold our clicks. Clerk has no
  // compare-and-set; merging only moves "first" earlier and "last" later, so this converges.
  let stored = profileReferrals((await clerk.users.getUser(userId)).privateMetadata);
  const before = stored;
  for (let attempt = 0; attempt < 4; attempt++) {
    const pending = needed(stored);
    if (!Object.keys(pending).length) break;
    if (attempt > 0) await new Promise((r) => setTimeout(r, 200 + Math.random() * 300));
    // privateMetadata deep-merges: only the courses that change are sent.
    await clerk.users.updateUserMetadata(userId, { privateMetadata: { referrals: pending } });
    stored = profileReferrals((await clerk.users.getUser(userId)).privateMetadata);
  }
  return { before, stored };
}

/**
 * The referred buyer's discount for a purchase now (rewards.referred in config/referrals.yaml), or
 * null when the rate is 0. A discount rule for lib/discounts.ts, so the usual limits apply.
 */
export function referralDiscountRule(settings: ReferralSettings, offering: string, nowMs: number = Date.now()): DiscountRule | null {
  const amountMinor = rateAt(rewardsFor(settings, offering).referred, nowMs);
  if (amountMinor <= 0) return null;
  return { id: REFERRAL_DISCOUNT_ID, label: "Referral", amountMinor, who: { everyone: true }, offerings: [offering], exclusive: false };
}

/**
 * Whether these two people are in one household of this customer (lib/referral-household.ts). False
 * when the household files can't be read: the purchase is credited as usual, and the same check runs
 * again before any reward is paid (lib/referral-payouts.ts).
 */
function inOneHousehold(customer: string, a: { userId: string; emails: readonly string[] }, b: { userId: string; emails: readonly string[] }): boolean {
  try {
    const events = loadHouseholdEvents(customer);
    if (!events.length) return false;
    const records = loadAllEnrollmentRecords(customer);
    const emailsOf = (p: typeof a) => [...p.emails, ...paymentEmails(records, p.userId)];
    return sameHousehold(emailsOf(a), emailsOf(b), referralHouseholds(events, records));
  } catch (e) {
    console.error(`[referrals] household check skipped at checkout: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/**
 * The referrer credited for this purchase, or null: no counting click in the window, the
 * referrer's link doesn't count (disabled, may not share), the buyer referred themselves, the
 * buyer isn't new (see config/referrals.yaml), or both are in one household. Never throws.
 */
export async function referrerForPurchase(
  customer: string,
  offering: string,
  /** `otherEmails`: the buyer account's verified addresses (accountEmails), for the self-referral check. */
  buyer: { userId: string; email: string; otherEmails?: readonly string[]; createdAtMs: number | null; referrals: Record<string, ProfileEntry> },
  nowMs: number = Date.now()
): Promise<string | null> {
  try {
    const settings = loadReferralSettings(customer);
    const rules = rulesFor(settings, offering);
    const touch = countingTouch(Object.hasOwn(buyer.referrals, offering) ? buyer.referrals[offering] : undefined, rules.attribution, rules.windowDays, nowMs);
    if (!touch || touch.referrer === buyer.userId) return null;
    const referrer = await (await clerkClient()).users.getUser(touch.referrer);
    // A verified address only: an unverified primary email could claim someone else's share rights.
    const referrerEmail = verifiedAccountEmail(referrer) ?? null;
    if (!mayShare(customer, offering, { email: referrerEmail, userId: touch.referrer }, settings)) return null;
    const { hadThisCourse } = personCourses(customer, offering, { email: buyer.email, userId: buyer.userId });
    // Every address of the referrer's, not only the primary: a second address (or a primary
    // switched before the purchase) is still theirs.
    const referrerEmails = accountEmails(referrer, { withPrimary: true });
    const credited = referralCredit({
      referrerUserId: touch.referrer,
      referrerEmail,
      referrerEmails,
      buyerUserId: buyer.userId,
      buyerEmail: buyer.email,
      buyerEmails: buyer.otherEmails,
      buyerWasStudent: !buyerEligible(
        rules,
        { hadThisCourse, createdAtMs: buyer.createdAtMs, inNotNewGroup: inAnyDiscountGroup(customer, buyer.email, settings.notNewGroups) },
        touch.at
      ),
    });
    if (!credited) return null;
    // Within one household: no reward for the referrer, and no referral discount for the buyer.
    const household = inOneHousehold(
      customer,
      { userId: credited, emails: accountEmails(referrer) },
      { userId: buyer.userId, emails: [buyer.email, ...(buyer.otherEmails ?? [])] }
    );
    return household ? null : credited;
  } catch {
    return null; // deleted referrer, bad settings file, Clerk unreachable: no credit
  }
}
