import { loadDiscountsForCustomer } from "@/lib/discounts-load";
import { loadCreditEnrollments, loadEnrollmentRecords } from "@/lib/enrollment-records";
import { kitTags } from "@/lib/kit";
import { loadManualStudentsForCustomer, loadStudentsForCustomer, normalizeEmail } from "@/lib/students";

/** Tag for a group from discounts.yaml (e.g. the past XL students). */
export const groupTag = (name: string) => `group: ${name}`;

/**
 * Who to add to the customer's Kit list, with tags. By default only people who agreed to emails:
 * buyers who ticked "email me about future classes" at checkout (paid, not refunded, or with a
 * credit) → "student: <offering>". A purchase alone is not consent to a mailing list.
 *
 * With `lists` (the owner has checked consent and unsubscribes for them first), also:
 * - groups in discounts.yaml (emails, group files such as past XL students, and offering history) →
 *   "group: <name>";
 * - students.yaml rows → "student: <offering>".
 * Used by scripts/kit-sync.ts (safe to re-run: Kit upserts, and never re-subscribes the unsubscribed).
 */
export function kitSyncPlan(customer: string, opts: { lists?: boolean } = {}): Map<string, Set<string>> {
  const plan = new Map<string, Set<string>>();
  const add = (email: string, tag: string) => {
    const e = normalizeEmail(email);
    if (!e.includes("@")) return;
    const tags = plan.get(e) ?? new Set<string>();
    tags.add(tag);
    plan.set(e, tags);
  };
  for (const r of loadEnrollmentRecords(customer)) if (r.newsOptIn) add(r.email, kitTags.student(r.offering));
  for (const e of loadCreditEnrollments(customer)) if (e.newsOptIn) add(e.email, kitTags.student(e.offering));
  if (!opts.lists) return plan;
  const discounts = loadDiscountsForCustomer(customer);
  // Everyone who ever had access (students.yaml + paid records, expired included; refunds left out):
  // the same history discount groups use for `offerings:` membership (lib/discounts-load.ts).
  // Household members are left out: the payer typed their address; they never agreed to emails.
  const history = loadStudentsForCustomer(customer, { household: false }).students;
  for (const [name, group] of Object.entries(discounts.config.groups)) {
    for (const e of group.emails) add(e, groupTag(name));
    for (const e of discounts.fileMembers.get(name) ?? []) add(e, groupTag(name));
    if (group.offerings.length) {
      for (const s of history) if (s.offerings.some((o) => group.offerings.includes(o))) add(s.email, groupTag(name));
    }
  }
  for (const s of loadManualStudentsForCustomer(customer).students) for (const o of s.offerings) add(s.email, kitTags.student(o));
  return plan;
}
