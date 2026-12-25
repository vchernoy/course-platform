"use server";

import { auth } from "@clerk/nextjs/server";
import { canViewOffering, getCurrentUserEmail } from "@/lib/authz";
import { PLATFORM_SUPPORT_EMAIL } from "@/lib/brand";
import { customerOfOffering, customerOfSite } from "@/lib/content-roots";
import { offeringNextStepWithSalesPage, type OfferingNextStep } from "@/lib/no-access";
import { loadOffering, type OfferingSalesPage } from "@/lib/offerings";
import { accessPausedByDispute, pausedAccessContact } from "@/lib/paused-access";
import { platformPaymentsReady } from "@/lib/payments-ready";
import { fallbackRecipient } from "@/lib/question-email";
import { loadSitePageForViewer, sitePageSourceOrNull } from "@/lib/site-page-load";
import { isSafeSlug } from "@/lib/slug";

export type NoAccessHelp = {
  /** The course's sales page, when everyone may open it. */
  nextStep: OfferingNextStep | null;
  /** Where to write for help: the course's support address when its page is open, else the platform's. */
  contact: string;
  /** Their payment is disputed (lib/paused-access.ts): the page says so instead of offering to buy. */
  paused?: true;
};

/**
 * For the 403 page of a course (app/forbidden.tsx, which gets no route params): the next step it
 * may offer the signed-in viewer. Says only what the course's public page (`/p/<slug>`) already
 * shows anyone, or a site page (`salesPage`) the viewer may read anyway; for a missing, private, draft or not-yet-open course, the same answer as for none.
 * Signed-in viewers who can't open the course only. Someone whose own access is paused by a payment
 * dispute is told that instead.
 */
export async function offeringNoAccessHelp(offeringSlug: unknown): Promise<NoAccessHelp> {
  const none: NoAccessHelp = { nextStep: null, contact: PLATFORM_SUPPORT_EMAIL };
  if (typeof offeringSlug !== "string" || !isSafeSlug(offeringSlug)) return none;
  const { userId } = await auth();
  if (!userId) return none;
  // Only for people the course is closed to; anyone who can open it needs no way in.
  const email = await getCurrentUserEmail();
  if (await canViewOffering(email, offeringSlug)) return none;
  if (pausedFor(email, offeringSlug)) return { nextStep: null, contact: pausedAccessContact(offeringSlug), paused: true };
  let nextStep: OfferingNextStep | null;
  try {
    nextStep = await offeringNextStepWithSalesPage(
      offeringSlug,
      loadOffering(offeringSlug),
      platformPaymentsReady(offeringSlug),
      (sp) => salesPageReadable(offeringSlug, sp)
    );
  } catch {
    return none;
  }
  if (!nextStep) return none;
  const customer = customerOfOffering(offeringSlug);
  let contact = PLATFORM_SUPPORT_EMAIL;
  try {
    if (customer) contact = fallbackRecipient(customer) || PLATFORM_SUPPORT_EMAIL;
  } catch {
    contact = PLATFORM_SUPPORT_EMAIL;
  }
  return { nextStep, contact };
}

function pausedFor(email: string | undefined, offeringSlug: string): boolean {
  try {
    return accessPausedByDispute(email, offeringSlug);
  } catch {
    return false;
  }
}

/**
 * Whether the viewer may read the offering's sales page now, decided by the site page route's own
 * check (loadSitePageForViewer: draft, opensAt, visibility, sharedWith) and not locked for them by
 * `access` (members, groups). The site must be the offering's customer's.
 */
async function salesPageReadable(offeringSlug: string, sp: OfferingSalesPage): Promise<boolean> {
  try {
    const customer = customerOfOffering(offeringSlug);
    if (!customer || customerOfSite(sp.site) !== customer) return false;
    const hit = await loadSitePageForViewer(sp.site, sp.page);
    if (!hit || hit.view.locked) return false;
    return sitePageSourceOrNull(sp.site, sp.page) !== null;
  } catch {
    return false;
  }
}
