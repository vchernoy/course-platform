import { auth, currentUser } from "@clerk/nextjs/server";
import { cookies } from "next/headers";
import { forbidden } from "next/navigation";
import { grantCookieName, verifyGrant } from "@/lib/paid-access-grant";
import { isSafeSlug } from "@/lib/slug";
import { stripeWebhookSecret } from "@/lib/stripe";
import { emailHasOfferingAccess, normalizeEmail } from "@/lib/students";

/**
 * Primary Clerk email used for allowlist matching.
 * Uses primary email when set; otherwise first verified email address.
 */
export async function getCurrentUserEmail(): Promise<string | undefined> {
  const user = await currentUser();
  if (!user) return undefined;

  const primary = user.primaryEmailAddress?.emailAddress;
  if (primary) return normalizeEmail(primary);

  const verified = user.emailAddresses.find(
    (addr) => addr.verification?.status === "verified"
  );
  const fallback = verified?.emailAddress;
  return fallback ? normalizeEmail(fallback) : undefined;
}

/** Authorize against config/students.yaml (server-side file read). */
export function canAccessOffering(
  email: string | undefined,
  offeringSlug: string
): boolean {
  if (!email) return false;
  return emailHasOfferingAccess(email, offeringSlug);
}

/**
 * True when the signed-in user holds a valid post-payment grant for this offering (set by
 * /p/<slug>/checkout/return after Stripe confirmed the payment; bridges the wait for the deploy that
 * publishes their enrollment record).
 */
export async function hasPaidAccessGrant(offeringSlug: string): Promise<boolean> {
  const secret = stripeWebhookSecret();
  if (!secret || !isSafeSlug(offeringSlug)) return false;
  const { userId } = await auth();
  if (!userId) return false;
  const value = (await cookies()).get(grantCookieName(offeringSlug))?.value;
  return verifyGrant(secret, offeringSlug, userId, value, Math.floor(Date.now() / 1000));
}

/** Enrolled (students.yaml or a paid record), or paid moments ago (grant cookie). */
export async function canAccessOfferingNow(email: string | undefined, offeringSlug: string): Promise<boolean> {
  return canAccessOffering(email, offeringSlug) || (await hasPaidAccessGrant(offeringSlug));
}

/** @deprecated use canAccessOffering — same behavior */
export function canAccessCourse(
  email: string | undefined,
  slug: string
): boolean {
  return canAccessOffering(email, slug);
}

/**
 * Page-level guard for enrolled-only pages. The /offerings/[offeringSlug] layout checks access too,
 * but Next.js can render a page segment without re-running its layout (client-side navigation
 * requests only the segments that changed), so every page and its metadata checks on its own.
 */
export async function requireOfferingAccess(offeringSlug: string): Promise<void> {
  if (!(await canAccessOfferingNow(await getCurrentUserEmail(), offeringSlug))) forbidden();
}

/** For generateMetadata: titles of lessons are only shown to people who may open them. */
export async function mayViewOffering(offeringSlug: string): Promise<boolean> {
  return canAccessOfferingNow(await getCurrentUserEmail(), offeringSlug);
}
