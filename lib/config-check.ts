/**
 * Build-time check of each customer's private config files (scripts/sync-sources.ts, the npm
 * `prebuild` step). The site reads these files at request time, and one bad entry makes the whole
 * file unusable: a bad admins.yaml locks every admin out, a bad students.yaml or discounts.yaml
 * breaks course and checkout pages. Checked here, a mistake stops the build with a clear message,
 * and Vercel keeps serving the last good deploy.
 */
import path from "node:path";
import { loadAdminsForCustomer } from "@/lib/admins";
import { loadDiscountsForCustomer } from "@/lib/discounts-load";
import { loadReferralSettings } from "@/lib/referral-profile";
import { loadManualStudentsForCustomer } from "@/lib/students";
import { loadGroupsForCustomer } from "@/lib/user-groups";

/** Email addresses in an error message become `a…@host`, so build logs carry no full address. */
export function maskEmails(text: string): string {
  return text.replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+)/g, "$1…@$2");
}

const CHECKS: { file: string; load: (customer: string) => unknown }[] = [
  { file: "admins.yaml", load: loadAdminsForCustomer },
  { file: "students.yaml", load: loadManualStudentsForCustomer },
  { file: "discounts.yaml", load: loadDiscountsForCustomer },
  { file: "referrals.yaml", load: loadReferralSettings },
  { file: "groups.yaml", load: loadGroupsForCustomer },
];

/** Problems in one customer's config files, one message each (empty: all good). */
export function checkCustomerConfig(customer: string): string[] {
  const problems: string[] = [];
  for (const check of CHECKS) {
    try {
      check.load(customer);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // File paths in messages are absolute; show them relative to the project.
      const relative = msg.split(`${process.cwd()}${path.sep}`).join("");
      problems.push(`${customer} ${check.file}: ${maskEmails(relative)}`);
    }
  }
  return problems;
}
