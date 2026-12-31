/**
 * Owners' access changes (lib/access-changes.ts) as the Enrollments page shows them: the list under
 * "Student access", and the note on a payment whose buyer's access an owner changed. Pure.
 */
import { accessChangeFor, type AccessChange } from "@/lib/access-changes";
import { studentAccessUntil, studentAllowsOffering, type StudentsConfig } from "@/lib/students";

/** `accessNow`: the person's access now, or null when a later change replaced this one. */
export type AccessChangeRow = { change: AccessChange; accessNow: string | null };

const REASON: Record<NonNullable<AccessChange["reason"]>, string> = {
  added: "added",
  extended: "access set",
  closed: "closed",
  "moved-from": "moved to another email",
  "moved-to": "moved here from another email",
};

/** What the owner did, in a few words. */
export function accessChangeText(c: Pick<AccessChange, "action" | "reason">): string {
  return c.reason ? REASON[c.reason] : c.action === "end" ? "closed" : "access set";
}

/** This course's changes, newest first. `latest`: latestAccessChanges(); `effective`: everyone's access now. */
export function accessChangeRows(
  changes: readonly AccessChange[],
  latest: ReadonlyMap<string, AccessChange>,
  effective: StudentsConfig,
  offeringSlug: string,
  today: string
): AccessChangeRow[] {
  const accessNow = (email: string) => {
    if (!studentAllowsOffering(effective, email, offeringSlug, today)) return "no access";
    const until = studentAccessUntil(effective, email, offeringSlug);
    return `has access${until ? ` until ${until}` : ""}`;
  };
  return changes
    .filter((c) => c.offering === offeringSlug)
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
    .map((change) => ({ change, accessNow: accessChangeFor(latest, change.email, offeringSlug)?.id === change.id ? accessNow(change.email) : null }));
}

/** The latest change of the buyer's access to this course, when an owner made it after this payment. */
export function changeAfterPayment(latest: ReadonlyMap<string, AccessChange>, payment: { email: string; paidAt: string }, offeringSlug: string): AccessChange | undefined {
  const c = accessChangeFor(latest, payment.email, offeringSlug);
  return c && c.at > payment.paidAt ? c : undefined;
}
