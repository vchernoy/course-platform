import {
  emailIsAdminFromConfig,
  getAdminAccessFromConfig,
  loadAdminsForCustomer,
  mergeAdminsConfigs,
  canAdminAccessOfferingFromConfig,
  canAdminAccessSiteFromConfig,
  canAdminMutateOfferingFromConfig,
  canAdminMutateSiteFromConfig,
  canAdminPublishOfferingFromConfig,
  canAdminPublishSiteFromConfig,
  canAdminSeeEnrollmentsFromConfig,
  canAdminOwnAllOfferingsFromConfig,
  listAdminAllowedOfferingSlugsFromConfig,
  listAdminAllowedSiteSlugsFromConfig,
  type AdminAccess,
  type AdminsConfig,
} from "@/lib/admins";
import { customerOfOffering, customerOfSite, listCustomerIds } from "@/lib/content-roots";
import { listOfferingSlugs } from "@/lib/offerings";

/*
 * Admin rights are per customer: an assignment in one customer's admins.yaml applies only to that
 * customer's offerings and sites (`platform` scope = all of that customer's items).
 */

function adminsForOffering(offeringSlug: string): AdminsConfig | null {
  const customer = customerOfOffering(offeringSlug);
  return customer ? loadAdminsForCustomer(customer) : null;
}

function adminsForSite(siteSlug: string): AdminsConfig | null {
  const customer = customerOfSite(siteSlug);
  return customer ? loadAdminsForCustomer(customer) : null;
}

/** True if this email is an admin of any customer. */
export function emailIsAdmin(email: string | undefined): boolean {
  return listCustomerIds().some((c) => emailIsAdminFromConfig(loadAdminsForCustomer(c), email));
}

/**
 * Role and assignments across all customers (for display only; authorization uses the
 * per-item checks below, which never mix customers).
 */
export function getAdminAccess(email: string | undefined): AdminAccess | null {
  const merged = mergeAdminsConfigs(listCustomerIds().map((c) => loadAdminsForCustomer(c)));
  return getAdminAccessFromConfig(merged, email);
}

/** Alias: admin panel requires any configured admin row. */
export function canAccessAdmin(email: string | undefined): boolean {
  return emailIsAdmin(email);
}

export function canAdminAccessOffering(email: string | undefined, offeringSlug: string): boolean {
  const config = adminsForOffering(offeringSlug);
  return config ? canAdminAccessOfferingFromConfig(config, email, offeringSlug) : false;
}

/** Save/discard/publish lesson drafts: owner/editor on an offering-granting assignment only. */
export function canAdminMutateOffering(email: string | undefined, offeringSlug: string): boolean {
  const config = adminsForOffering(offeringSlug);
  return config ? canAdminMutateOfferingFromConfig(config, email, offeringSlug) : false;
}

/** Enrollments and payments of an offering: owners only (lib/admins.ts). */
/** Publish a lesson draft: owners of the offering only (#7); editors save and discard drafts. */
export function canAdminPublishOffering(email: string | undefined, offeringSlug: string): boolean {
  const config = adminsForOffering(offeringSlug);
  return config ? canAdminPublishOfferingFromConfig(config, email, offeringSlug) : false;
}

/**
 * Giving a credit (lib/credits.ts) usable for these courses: owner of each of them; for "all" (any
 * course, future ones too), owner of every course of the customer.
 */
export function canAdminGiveCredit(email: string | undefined, fromOffering: string, offerings: "all" | readonly string[]): boolean {
  if (!canAdminSeeEnrollments(email, fromOffering)) return false;
  if (offerings === "all") {
    const config = adminsForOffering(fromOffering);
    return config ? canAdminOwnAllOfferingsFromConfig(config, email) : false;
  }
  return offerings.length > 0 && offerings.every((o) => customerOfOffering(o) === customerOfOffering(fromOffering) && canAdminSeeEnrollments(email, o));
}

export function canAdminSeeEnrollments(email: string | undefined, offeringSlug: string): boolean {
  const config = adminsForOffering(offeringSlug);
  return config ? canAdminSeeEnrollmentsFromConfig(config, email, offeringSlug) : false;
}

/** Filters slugs to those this admin may manage, checking each against its own customer. */
export function listAdminAllowedOfferingSlugs(
  email: string | undefined,
  allOfferingSlugs: readonly string[]
): string[] {
  const allowed = new Set<string>();
  for (const customer of listCustomerIds()) {
    const mine = allOfferingSlugs.filter((s) => customerOfOffering(s) === customer);
    if (mine.length === 0) continue;
    for (const s of listAdminAllowedOfferingSlugsFromConfig(loadAdminsForCustomer(customer), email, mine)) {
      allowed.add(s);
    }
  }
  return allOfferingSlugs.filter((s) => allowed.has(s));
}

export function canAdminAccessSite(email: string | undefined, siteSlug: string): boolean {
  const config = adminsForSite(siteSlug);
  return config ? canAdminAccessSiteFromConfig(config, email, siteSlug) : false;
}

/** Save/discard site page drafts: owner/editor on a site-granting assignment only. */
export function canAdminMutateSite(email: string | undefined, siteSlug: string): boolean {
  const config = adminsForSite(siteSlug);
  return config ? canAdminMutateSiteFromConfig(config, email, siteSlug) : false;
}

/** Publish a site page draft, or create/delete a published page: owners of the site only (#7, #118). */
export function canAdminPublishSite(email: string | undefined, siteSlug: string): boolean {
  const config = adminsForSite(siteSlug);
  return config ? canAdminPublishSiteFromConfig(config, email, siteSlug) : false;
}

export function listAdminAllowedSiteSlugs(
  email: string | undefined,
  allSiteSlugs: readonly string[]
): string[] {
  const allowed = new Set<string>();
  for (const customer of listCustomerIds()) {
    const mine = allSiteSlugs.filter((s) => customerOfSite(s) === customer);
    if (mine.length === 0) continue;
    for (const s of listAdminAllowedSiteSlugsFromConfig(loadAdminsForCustomer(customer), email, mine)) {
      allowed.add(s);
    }
  }
  return allSiteSlugs.filter((s) => allowed.has(s));
}

/**
 * "Connect the bot" on an offering's Telegram page re-points the one platform-wide bot's webhook
 * (#118), so it takes an owner of every offering of the offering's customer (`platform` scope, or
 * legacy `offerings: ["*"]`), not just an owner of this offering.
 */
export function canAdminConnectTelegramBot(email: string | undefined, offeringSlug: string): boolean {
  const config = adminsForOffering(offeringSlug);
  return config ? canAdminOwnAllOfferingsFromConfig(config, email) : false;
}

/** Owns at least one offering (platform alerts are about payments, so they're for owners). */
export function isAnyOfferingOwner(email: string | undefined): boolean {
  if (!email) return false;
  return listAdminAllowedOfferingSlugs(email, listOfferingSlugs()).some((s) => canAdminSeeEnrollments(email, s));
}

/** Admins who may save drafts of this offering: whose drafts an owner may publish (#7). */
export function offeringDraftAuthors(offeringSlug: string): string[] {
  const config = adminsForOffering(offeringSlug);
  return config ? config.admins.map((a) => a.email).filter((e) => canAdminMutateOfferingFromConfig(config, e, offeringSlug)) : [];
}

/** Admins who may save drafts of this site's pages. */
export function siteDraftAuthors(siteSlug: string): string[] {
  const config = adminsForSite(siteSlug);
  return config ? config.admins.map((a) => a.email).filter((e) => canAdminMutateSiteFromConfig(config, e, siteSlug)) : [];
}
