import { loadDiscountsForCustomer } from "@/lib/discounts-load";
import { loadEnrollmentRecords } from "@/lib/enrollment-records";
import { kitTags } from "@/lib/kit";
import { loadManualStudentsForCustomer, loadStudentsForCustomer, normalizeEmail } from "@/lib/students";

/** Tag for a group from discounts.yaml (e.g. the past XL students). */
export const groupTag = (name: string) => `group: ${name}`;

/**
 * Everyone the platform already knows for one customer, with the Kit tags they should have:
 * - groups in discounts.yaml (emails, group files such as past XL students, and offering history) →
 *   "group: <name>";
 * - paid enrollments (not refunded) and students.yaml rows → "student: <offering>".
 * Used by scripts/kit-sync.ts for the one-time import (and safe to re-run: Kit upserts).
 */
export function kitSyncPlan(customer: string): Map<string, Set<string>> {
  const plan = new Map<string, Set<string>>();
  const add = (email: string, tag: string) => {
    const e = normalizeEmail(email);
    if (!e.includes("@")) return;
    const tags = plan.get(e) ?? new Set<string>();
    tags.add(tag);
    plan.set(e, tags);
  };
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
  for (const r of loadEnrollmentRecords(customer)) add(r.email, kitTags.student(r.offering));
  for (const s of loadManualStudentsForCustomer(customer).students) for (const o of s.offerings) add(s.email, kitTags.student(o));
  return plan;
}
