/**
 * Build-time check of each customer's private config files (scripts/sync-sources.ts, the npm
 * `prebuild` step). The site reads these files at request time, and one bad entry makes the whole
 * file unusable: a bad admins.yaml locks every admin out, a bad students.yaml or discounts.yaml
 * breaks course and checkout pages. Checked here, a mistake freezes that customer at their last good
 * sources, or stops the build if there are none, with a clear message.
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
  return text.replace(/([\p{L}\p{M}\p{N}._%+-])[\p{L}\p{M}\p{N}._%+-]*@([\p{L}\p{M}\p{N}.-]+)/gu, "$1…@$2");
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** File paths in messages are absolute: show them relative to the project, and no full email address. */
function logLine(customer: string, file: string, message: string): string {
  return `${customer} ${file}: ${maskEmails(message.split(`${process.cwd()}${path.sep}`).join(""))}`;
}

const CHECKS: { file: string; load: (customer: string) => unknown }[] = [
  { file: "admins.yaml", load: loadAdminsForCustomer },
  { file: "students.yaml", load: loadManualStudentsForCustomer },
  { file: "discounts.yaml", load: loadDiscountsForCustomer },
  { file: "referrals.yaml", load: loadReferralSettings },
  { file: "groups.yaml", load: loadGroupsForCustomer },
  { file: "referrals.yaml", load: referralGroupsExist },
  { file: "offering.yaml", load: salesPagesAreOwn },
];

/** `missing`: the page just isn't there now. Else it may be somebody else's, which must never deploy. */
export type SalesPageProblem = { message: string; missing: boolean };

/**
 * An offering's `salesPage` must name an existing page of an existing site of the same customer.
 * What is wrong with it, or null.
 *
 * A site or page that is broken or gone (`missing`) is reported and nothing more: without its sales
 * page a course links to its own `/p/<slug>`, if that is open to everyone (lib/no-access.ts,
 * lib/referral-sales-page.ts), and the same build makes paid enrollments go live. A site of another
 * customer, or one that two sources have, is a config mistake like the others here.
 */
export function salesPageProblem(customer: string, offering: string): SalesPageProblem | null {
  let salesPage;
  try {
    salesPage = loadOffering(offering).salesPage;
  } catch {
    return null; // an invalid offering.yaml is reported by the content check
  }
  if (!salesPage) return null;
  const { site, page } = salesPage;
  const problem = (missing: boolean, why: string) => ({ missing, message: `salesPage: ${why}` });
  let owner: string | null;
  try {
    owner = customerOfSite(site);
  } catch (e) {
    return problem(false, reason(e));
  }
  if (!owner) return problem(true, `site ${site} not found`);
  if (owner !== customer) return problem(false, `site ${site} belongs to another customer`);
  try {
    loadSite(site);
  } catch (e) {
    return problem(true, `site ${site} can't be loaded (${reason(e).split("\n")[0]})`);
  }
  return fs.existsSync(sitePageFilePath(site, page)) ? null : problem(true, `site ${site} has no page ${page}`);
}

/** The customer's offerings whose sales page has a problem of this kind: "<offering>: <why>". */
function salesPageProblems(customer: string, missing: boolean): string[] {
  return listCollectionSlugs("offerings", customer).flatMap((offering) => {
    const p = salesPageProblem(customer, offering);
    return p?.missing === missing ? [`${offering}: ${p.message}`] : [];
  });
}

function salesPagesAreOwn(customer: string): void {
  const problems = salesPageProblems(customer, false);
  if (problems.length) throw new Error(problems.join("; "));
}

/** Sales pages that are broken or gone, one message each: for the log, never a reason to freeze or stop. */
export function missingSalesPages(customer: string): string[] {
  return salesPageProblems(customer, true).map((p) => logLine(customer, "offering.yaml", p));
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
      problems.push(logLine(customer, check.file, reason(e)));
    }
  }
  return problems;
}
