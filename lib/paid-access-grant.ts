import { createHmac, timingSafeEqual } from "crypto";

/**
 * Short-lived access right after payment (#21). The webhook commits the enrollment to the users
 * repository, which goes live with the next (batched) deploy; until then the buyer holds a signed,
 * httpOnly cookie for that one offering and that one Clerk user, set only after the checkout session
 * was confirmed as paid with Stripe. It is useless to anyone else (bound to the user id) and expires.
 */

export const GRANT_TTL_SECONDS = 6 * 60 * 60;

export function grantCookieName(offeringSlug: string): string {
  return `cp_paid_${offeringSlug}`;
}

function signature(secret: string, offeringSlug: string, userId: string, expires: number): string {
  // Domain-separated from the secret's other use (verifying Stripe webhook signatures).
  return createHmac("sha256", `course-platform paid-access grant v1:${secret}`)
    .update(`${offeringSlug}|${userId}|${expires}`)
    .digest("base64url");
}

/**
 * When a grant for a checkout created at `checkoutCreatedSeconds` stops working: a fixed window from
 * the checkout, so revisiting the saved return URL later can't extend access (e.g. after the paid
 * access ended or was revoked by deleting the record).
 */
export function grantExpiresAt(checkoutCreatedSeconds: number): number {
  return checkoutCreatedSeconds + GRANT_TTL_SECONDS;
}

export function signGrant(secret: string, offeringSlug: string, userId: string, expiresSeconds: number): string {
  return `${userId}.${expiresSeconds}.${signature(secret, offeringSlug, userId, expiresSeconds)}`;
}

export function verifyGrant(
  secret: string,
  offeringSlug: string,
  userId: string,
  value: string | undefined,
  nowSeconds: number
): boolean {
  if (!value || !secret) return false;
  const parts = value.split(".");
  if (parts.length !== 3) return false;
  const [who, exp, sig] = parts as [string, string, string];
  if (who !== userId || !/^\d{1,12}$/.test(exp)) return false;
  const expires = Number(exp);
  if (expires <= nowSeconds || expires > nowSeconds + GRANT_TTL_SECONDS) return false;
  const expected = Buffer.from(signature(secret, offeringSlug, userId, expires));
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
