import { createHmac, timingSafeEqual } from "crypto";

/**
 * Short-lived access right after payment (#21). The webhook commits the enrollment to the users
 * repository, which goes live with the next (batched) deploy; until then the buyer holds a signed,
 * httpOnly cookie for that one offering and that one Clerk user, set only after the checkout session
 * was confirmed as paid with Stripe. It is useless to anyone else (bound to the user id) and expires.
 *
 * It also names the checkout (or the credit) it came from, so a refund, a card dispute (until it is
 * won) or an owner's Close access ends it at once (grantRevoked), not when the cookie expires: the
 * webhook records them in the buyer's live payment state (lib/zoom-join.ts), which every access check
 * through the grant reads.
 */
import { disputeHolds } from "./disputes";
import type { ZoomPayments } from "./zoom";

export const GRANT_TTL_SECONDS = 6 * 60 * 60;

export function grantCookieName(offeringSlug: string): string {
  return `cp_paid_${offeringSlug}`;
}

const SESSION_RE = /^[A-Za-z0-9_-]{1,200}$/;

function signature(secret: string, offeringSlug: string, userId: string, expires: number, session: string): string {
  // Domain-separated from the secret's other use (verifying Stripe webhook signatures). v2 names the
  // checkout; v1 cookies (no checkout, so no way to see a refund) no longer verify.
  return createHmac("sha256", `course-platform paid-access grant v2:${secret}`)
    .update(`${offeringSlug}|${userId}|${expires}|${session}`)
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

/** `session`: the Stripe checkout session id, or the credit id of a credit checkout. */
export function signGrant(secret: string, offeringSlug: string, userId: string, expiresSeconds: number, session: string): string {
  if (!SESSION_RE.test(session)) throw new Error("unexpected checkout id for a grant");
  return `${userId}.${expiresSeconds}.${session}.${signature(secret, offeringSlug, userId, expiresSeconds, session)}`;
}

/** The grant's checkout (and when it stops working) when the cookie is valid for this user and offering; else null. */
export function verifyGrant(
  secret: string,
  offeringSlug: string,
  userId: string,
  value: string | undefined,
  nowSeconds: number
): { session: string; expires: number } | null {
  if (!value || !secret) return null;
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const [who, exp, session, sig] = parts as [string, string, string, string];
  if (who !== userId || !/^\d{1,12}$/.test(exp) || !SESSION_RE.test(session)) return null;
  const expires = Number(exp);
  if (expires <= nowSeconds || expires > nowSeconds + GRANT_TTL_SECONDS) return null;
  const expected = Buffer.from(signature(secret, offeringSlug, userId, expires, session));
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected) ? { session, expires } : null;
}

/**
 * Whether the grant's checkout no longer gives access: refunded or held by a dispute (in the live
 * payment state, or in a deployed record), or an owner closed this person's access after the checkout.
 */
export function grantRevoked(grant: { session: string; expires: number }, live: ZoomPayments, deployedRefund: boolean): boolean {
  if (deployedRefund || live.refunded.includes(grant.session)) return true;
  const disputes = Object.entries(live.disputes ?? {}).map(([dispute, d]) => ({ dispute, stripeSession: d.session, state: d.state, at: d.at }));
  if (disputeHolds(disputes).has(grant.session)) return true;
  if (!live.closedAt) return false;
  const closed = Date.parse(live.closedAt);
  if (!Number.isFinite(closed)) return false;
  const paidIso = live.paidAt && Object.hasOwn(live.paidAt, grant.session) ? live.paidAt[grant.session] : undefined;
  const paid = paidIso ? Date.parse(paidIso) : (grant.expires - GRANT_TTL_SECONDS) * 1000;
  return closed > paid;
}
