import { accessChangeFor, latestAccessChanges } from "@/lib/access-changes";
import { PLATFORM_SUPPORT_EMAIL } from "@/lib/brand";
import { customerOfOffering } from "@/lib/content-roots";
import { householdAccessRows, loadAccessChanges, loadAllEnrollmentRecords, loadHouseholds } from "@/lib/enrollment-records";
import { fallbackRecipient } from "@/lib/question-email";
import { normalizeEmail, todayUtc } from "@/lib/students";

/**
 * Whether an open card dispute (lib/disputes.ts) is why this person can't open the course: they paid
 * for it, or are in the household of that payment, and would have access if it were won. For the
 * message they see instead of "not enrolled" or "Pay". The caller has checked they have no access.
 */
export function accessPausedByDispute(email: string | undefined, offeringSlug: string, today: string = todayUtc()): boolean {
  const customer = email ? customerOfOffering(offeringSlug) : null;
  if (!email || !customer) return false;
  const held = loadAllEnrollmentRecords(customer).filter((r) => r.dispute && r.offering === offeringSlug && (!r.until || r.until >= today));
  if (!held.length) return false;
  const me = normalizeEmail(email);
  // Closed or moved by an owner: that stands, whatever becomes of the dispute.
  if (accessChangeFor(latestAccessChanges(loadAccessChanges(customer)), me, offeringSlug)?.action === "end") return false;
  return held.some((r) => normalizeEmail(r.email) === me) || householdAccessRows(held, loadHouseholds(customer)).some((m) => normalizeEmail(m.email) === me);
}

/** Who someone with paused access writes to: the course's support address, else the platform's. */
export function pausedAccessContact(offeringSlug: string): string {
  try {
    const customer = customerOfOffering(offeringSlug);
    return (customer && fallbackRecipient(customer)) || PLATFORM_SUPPORT_EMAIL;
  } catch {
    return PLATFORM_SUPPORT_EMAIL;
  }
}
