import { auth, currentUser } from "@clerk/nextjs/server";
import { cookies } from "next/headers";
import { forbidden, redirect } from "next/navigation";
import { customerOfOffering } from "@/lib/content-roots";
import { loadAllEnrollmentRecords } from "@/lib/enrollment-records";
import { grantCookieName, grantRevoked, verifyGrant } from "@/lib/paid-access-grant";
import { readState } from "@/lib/user-state";
import { liveDisputes, zoomPayments } from "@/lib/zoom";
import { isSafeSlug } from "@/lib/slug";
import { stripeWebhookSecret } from "@/lib/stripe";
import { emailHasOfferingAccess } from "@/lib/students";
import { accountEmails, verifiedAccountEmail } from "@/lib/verified-email";
import { canAdminMutateOffering } from "@/lib/admin-auth";
import { isPublicOfferingLanding, loadOffering, offeringReleased } from "@/lib/offerings";
import { offeringForViewer, type ViewerOffering } from "@/lib/offering-release";
import { accountName } from "@/lib/account-name";
import { VIEW_AS_COOKIE, parseViewAs, type ViewAs } from "@/lib/view-as";

/**
 * Clerk email used for allowlist matching: the primary address when verified, otherwise the first
 * verified address ({@link verifiedAccountEmail}).
 */
export async function getCurrentUserEmail(): Promise<string | undefined> {
  const user = await currentUser();
  return user ? verifiedAccountEmail(user) : undefined;
}

/**
 * The signed-in person, from one Clerk lookup: their email ({@link getCurrentUserEmail}), every
 * verified address, and the name on their account, if it has one (to keep next to the email, #400).
 */
export async function getCurrentPerson(): Promise<{ email?: string; emails: string[]; name?: string }> {
  const user = await currentUser();
  if (!user) return { emails: [] };
  const email = verifiedAccountEmail(user);
  const name = accountName(user);
  return { ...(email ? { email } : {}), emails: accountEmails(user), ...(name ? { name } : {}) };
}

/** Every verified address of the signed-in account (none when signed out). */
export async function getCurrentUserEmails(): Promise<string[]> {
  const user = await currentUser();
  return user ? accountEmails(user) : [];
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
 * publishes their enrollment record). A refund or an undecided or lost dispute of that checkout, or
 * an owner closing their access after it, ends the grant at once (lib/paid-access-grant.ts grantRevoked). When the live payment
 * state can't be read, the Clerk copy is used (readState), and failing that the grant stands.
 */
export async function hasPaidAccessGrant(offeringSlug: string): Promise<boolean> {
  const secret = stripeWebhookSecret();
  if (!secret || !isSafeSlug(offeringSlug)) return false;
  const { userId } = await auth();
  if (!userId) return false;
  const value = (await cookies()).get(grantCookieName(offeringSlug))?.value;
  const grant = verifyGrant(secret, offeringSlug, userId, value, Math.floor(Date.now() / 1000));
  if (!grant) return false;
  const user = await currentUser().catch(() => null);
  const live = zoomPayments(user ? await readState(user, ["zoomPayments"]).catch(() => undefined) : undefined, offeringSlug);
  const customer = customerOfOffering(offeringSlug);
  const deployedRefund = customer ? loadAllEnrollmentRecords(customer, liveDisputes(live)).some((r) => r.stripeSession === grant.session && (r.refund || r.dispute)) : false;
  return !grantRevoked(grant, live, deployedRefund);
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
  const email = await getCurrentUserEmail();
  if (await canViewOffering(email, offeringSlug)) return;
  // An editor previewing as a visitor lands where a visitor would: the public page.
  // (viewAsFor only reports visitor for offerings that have a public page.)
  if ((await viewAsFor(email, offeringSlug)) === "visitor") redirect(`/p/${offeringSlug}`);
  forbidden();
}

/**
 * Owners and editors of an offering (admins.yaml) may open its pages without an enrollment and see
 * draft and scheduled pages (#48).
 */
export function canEditOffering(email: string | undefined, offeringSlug: string): boolean {
  return canAdminMutateOffering(email, offeringSlug);
}

/**
 * An editor's "view as" mode for this offering (lib/view-as.ts), or null. Always null for people who
 * aren't owners or editors of it, so the cookie never matters for them.
 */
export async function viewAsFor(email: string | undefined, offeringSlug: string): Promise<ViewAs | null> {
  if (!canEditOffering(email, offeringSlug)) return null;
  const mode = parseViewAs((await cookies()).get(VIEW_AS_COOKIE)?.value);
  // The cookie covers every offering the editor edits. Visitor view needs a public page to land on
  // (and to show the bar with the way back), so offerings without one stay in editor view.
  if (mode === "visitor" && !hasPublicPage(offeringSlug)) return null;
  return mode;
}

function hasPublicPage(offeringSlug: string): boolean {
  try {
    return isPublicOfferingLanding(loadOffering(offeringSlug));
  } catch {
    return false;
  }
}

/** Owners and editors, unless they are viewing the offering as a student or a visitor. */
export async function canEditOfferingNow(email: string | undefined, offeringSlug: string): Promise<boolean> {
  return canEditOffering(email, offeringSlug) && (await viewAsFor(email, offeringSlug)) === null;
}

/**
 * Enrolled students, buyers holding a fresh grant, and the offering's owners and editors. An editor
 * viewing as a student keeps access (as if enrolled); viewing as a visitor, has none.
 */
export async function canViewOffering(email: string | undefined, offeringSlug: string): Promise<boolean> {
  if (canEditOffering(email, offeringSlug)) return (await viewAsFor(email, offeringSlug)) !== "visitor";
  // A draft or not-yet-open offering (#73) is for its owners and editors only.
  if (!offeringOpenNow(offeringSlug)) return false;
  return canAccessOfferingNow(email, offeringSlug);
}

/** Released (not a draft, opening date passed); false when it can't be loaded. */
export function offeringOpenNow(offeringSlug: string): boolean {
  try {
    return offeringReleased(loadOffering(offeringSlug));
  } catch {
    return false;
  }
}

/** For generateMetadata: titles of lessons are only shown to people who may open them. */
export async function mayViewOffering(offeringSlug: string): Promise<boolean> {
  return canViewOffering(await getCurrentUserEmail(), offeringSlug);
}

/**
 * The offering as the current viewer may see it: students get only released pages; owners and
 * editors get all of them, with drafts and scheduled pages marked (unless viewing as a student).
 * Throws if the offering is missing.
 */
export async function loadOfferingForViewer(offeringSlug: string): Promise<{ offering: ViewerOffering; canEdit: boolean }> {
  const canEdit = await canEditOfferingNow(await getCurrentUserEmail(), offeringSlug);
  return { offering: offeringForViewer(loadOffering(offeringSlug), { showUnreleased: canEdit }), canEdit };
}
