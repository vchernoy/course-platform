/**
 * Build-time check of each customer's private config files (scripts/sync-sources.ts, the npm
 * `prebuild` step). The site reads these files at request time, and one bad entry makes the whole
 * file unusable: a bad admins.yaml locks every admin out, a bad students.yaml or discounts.yaml
 * breaks course and checkout pages. Checked here, a mistake stops the build with a clear message,
 * and Vercel keeps serving the last good deploy.
 */
import fs from "node:fs";
import path from "node:path";
import { loadAdminsForCustomer } from "@/lib/admins";
import { customerOfSite, listCollectionSlugs } from "@/lib/content-roots";
import { loadOffering } from "@/lib/offerings";
import { loadSite, sitePageFilePath } from "@/lib/sites";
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
  { file: "referrals.yaml", load: referralGroupsExist },
  { file: "offering.yaml", load: salesPagesExist },
];

/**
 * `salesPage` of each of the customer's offerings must name an existing page of an existing site
 * of the same customer (a typo would silently drop the link from the course's 403 page; another
 * customer's site must never be named).
 */
export function salesPagesExist(customer: string): void {
  const problems: string[] = [];
  for (const slug of listCollectionSlugs("offerings", customer)) {
    let salesPage;
    try {
      salesPage = loadOffering(slug).salesPage;
    } catch {
      continue; // an invalid offering.yaml is reported by the content check
    }
    if (!salesPage) continue;
    const { site, page } = salesPage;
    const where = `${slug}: salesPage`;
    let owner: string | null;
    try {
      owner = customerOfSite(site);
    } catch (e) {
      problems.push(`${where}: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (!owner) {
      problems.push(`${where}: site ${site} not found`);
      continue;
    }
    if (owner !== customer) {
      problems.push(`${where}: site ${site} belongs to another customer`);
      continue;
    }
    try {
      loadSite(site);
    } catch (e) {
      problems.push(`${where}: site ${site} is invalid (${e instanceof Error ? e.message : String(e)})`);
      continue;
    }
    if (!fs.existsSync(sitePageFilePath(site, page))) problems.push(`${where}: site ${site} has no page ${page}`);
  }
  if (problems.length) throw new Error(problems.join("; "));
}

/** shareGroups / notNewGroups of referrals.yaml must name groups of discounts.yaml (a typo would silently match nobody). */
export function referralGroupsExist(customer: string): void {
  let settings: ReturnType<typeof loadReferralSettings>;
  let known: ReturnType<typeof loadDiscountsForCustomer>["config"]["groups"];
  try {
    settings = loadReferralSettings(customer);
    if (!settings.shareGroups.length && !settings.notNewGroups.length) return;
    known = loadDiscountsForCustomer(customer).config.groups;
  } catch {
    return; // a broken referrals.yaml or discounts.yaml is already reported by its own check
  }
  for (const [key, list] of [["shareGroups", settings.shareGroups], ["notNewGroups", settings.notNewGroups]] as const) {
    for (const g of list) if (!Object.hasOwn(known, g)) throw new Error(`${key}: group ${g} is not in discounts.yaml groups`);
  }
}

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
